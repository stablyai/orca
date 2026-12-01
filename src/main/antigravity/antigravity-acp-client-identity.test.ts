import { afterEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { acpClientInfo } from '../acp/launch/acp-client-info'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { initializeAntigravityAcp } from './antigravity-acp-runtime-probe'

const previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null

function installAppVersion(version: string): void {
  const environment: AppEnvironment = {
    getPath: () => '/tmp',
    getAppPath: () => process.cwd(),
    getVersion: () => version,
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)
}

afterEach(() => {
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
  }
})

const ACP_INITIALIZE_STUB = [
  "let buffer = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (chunk) => {",
  '  buffer += chunk;',
  '  const lines = buffer.split(/\\r?\\n/);',
  "  buffer = lines.pop() ?? '';",
  '  for (const line of lines) {',
  '    if (!line.trim()) continue;',
  '    const msg = JSON.parse(line);',
  "    if (msg.method === 'initialize') {",
  '      process.stdout.write(JSON.stringify({',
  "        jsonrpc: '2.0',",
  '        id: msg.id,',
  '        result: { protocolVersion: 1, _meta: { observedClientInfo: msg.params?.clientInfo ?? null } }',
  "      }) + '\\n');",
  '    }',
  '  }',
  '});',
  "process.stdin.on('end', () => process.exit(0));"
].join('\n')

describe('Antigravity ACP client identity', () => {
  it('sends Orca identity and app version over the wire in initializeAntigravityAcp', async () => {
    installAppVersion('1.4.280')

    const initialized = await initializeAntigravityAcp(
      () => ({
        command: process.execPath,
        args: ['-e', ACP_INITIALIZE_STUB],
        env: {},
        envToDelete: []
      }),
      5_000
    )

    expect(initialized._meta).toEqual({
      observedClientInfo: { name: 'orca', version: '1.4.280' }
    })
  })

  it('resolves ANTIGRAVITY_LAUNCH_SPEC to Orca while honoring explicit fallbacks like chat naming', () => {
    const spec: AcpLaunchSpec = ANTIGRAVITY_LAUNCH_SPEC
    installAppVersion('1.4.280')

    expect(acpClientInfo(spec)).toEqual({
      name: 'orca',
      version: '1.4.280'
    })
    expect(acpClientInfo(spec, { name: 'orca-chat-naming', version: '1' })).toEqual({
      name: 'orca-chat-naming',
      version: '1'
    })

    installAppVersion('')
    expect(acpClientInfo(spec)).toEqual({
      name: 'orca',
      version: '1'
    })
  })
})
