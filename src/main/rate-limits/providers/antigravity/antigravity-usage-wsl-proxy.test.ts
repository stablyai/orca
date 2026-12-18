import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import {
  hasCompleteStdoutFence,
  parseWslGuestProxyFields
} from '../../../wsl/execution/wsl-guest-environment'
import {
  isUsableWslHostGatewayIp,
  parseWslHostGatewayOutput,
  rewriteEnvLoopbackProxyUrls,
  WSL_HOST_GATEWAY_PROBE_SCRIPT
} from '../../../wsl/networking/wsl-host-proxy-gateway'
import { buildCasePreservingWslProxyScript } from './antigravity-usage-wsl-proxy-env'

it('parses eth0/VPN/resolv gateways safely and blocks credentialed rewrites off eth0', () => {
  const gateway = parseWslHostGatewayOutput(
    'route=8.8.8.8@eth0\nproc_route=01701CAC:0003@eth0\nresolv=192.168.1.53\n'
  )
  const vpn = parseWslHostGatewayOutput('route=10.8.0.1@tun0\n')
  const resolv = parseWslHostGatewayOutput(
    'proc_route=01701CAC:0001@eth0\nresolv=10.255.255.254\nresolv=192.168.1.53'
  )
  expect([gateway, vpn, resolv]).toEqual([
    { host: '172.28.112.1', verifiedByRoute: true },
    { host: '10.8.0.1', verifiedByRoute: false },
    { host: '192.168.1.53', verifiedByRoute: false }
  ])
  expect([
    isUsableWslHostGatewayIp('10.255.255.254'),
    isUsableWslHostGatewayIp('fe80::1'),
    isUsableWslHostGatewayIp('fd00::1')
  ]).toEqual([false, false, true])

  const cred = {
    HTTPS_PROXY: 'http://alice:s3cr3t@127.0.0.1:7890',
    HTTP_PROXY: 'http://[::ffff:127.0.0.1]:7890'
  }
  expect([
    rewriteEnvLoopbackProxyUrls(cred, vpn!),
    rewriteEnvLoopbackProxyUrls(cred, resolv!)
  ]).toEqual([null, null])
  expect(rewriteEnvLoopbackProxyUrls(cred, gateway!)).toEqual({
    HTTPS_PROXY: 'http://alice:s3cr3t@172.28.112.1:7890',
    HTTP_PROXY: 'http://172.28.112.1:7890'
  })
  if (process.platform !== 'win32') {
    const out = execFileSync('/bin/sh', ['-c', WSL_HOST_GATEWAY_PROBE_SCRIPT], { encoding: 'utf8' })
    expect(
      out
        .split(/\r?\n/)
        .filter(Boolean)
        .every((l) => /^(route|proc_route|resolv)=/.test(l))
    ).toBe(true)
  }
})

it('rejects incomplete guest proxy captures and preserves conflicting POSIX case off argv', () => {
  expect([
    hasCompleteStdoutFence('BEGIN payload', 'BEGIN', 'END'),
    parseWslGuestProxyFields(['http://127.0.0.1:7890']),
    parseWslGuestProxyFields(['http://127.0.0.1:7890', '', '', '', '', '', 'a\nb', ''])
  ]).toEqual([false, null, null])

  const carrier = buildCasePreservingWslProxyScript({
    HTTPS_PROXY: 'http://u:secret@127.0.0.1:7891',
    https_proxy: 'http://l:pw@127.0.0.1:7892',
    NO_PROXY: 'a.corp',
    no_proxy: 'b.corp',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  })
  expect(carrier?.script).toContain('ORCA_WSL_PROXY_')
  expect(carrier?.script).not.toMatch(/secret|7891|7892/)
  const probe = `printf "%s|%s|%s|%s|%s" "$HTTPS_PROXY" "$https_proxy" "$NO_PROXY" "$no_proxy" "\${ORCA_WSL_PROXY_0:-unset}"`
  if (process.platform !== 'win32') {
    expect(
      execFileSync('/bin/sh', ['-c', carrier!.script, '--', '/bin/sh', '-c', probe], {
        env: carrier!.env,
        encoding: 'utf8'
      })
    ).toBe('http://u:secret@127.0.0.1:7891|http://l:pw@127.0.0.1:7892|a.corp|b.corp|unset')
  }
})
