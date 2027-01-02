// What makes the desktop's status "blocked" in an ordinary move? The product's status owner and signed-in request, pairing
// kept from the first server, every published state with its cause. Usage: trace-status <pairing file> <readiness file> <stop file> [wrong]
import { existsSync, readFileSync } from 'node:fs'
import { RuntimeHostStatusOwner } from '../../src/shared/remote-runtime/host-status/runtime-host-status-owner'
import { runtimeHostStatusError } from '../../src/shared/remote-runtime/host-status/runtime-host-status'
import { sendRemoteRuntimeRequestOnSocket } from '../../src/shared/remote-runtime/requests/remote-runtime-request-socket'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../src/shared/remote-runtime/pairing/pairing'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../src/shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'

const [pairingFile = '', readinessFile = '', stopFile = '', wrong] = process.argv.slice(2)
const offer = parsePairingCode(readFileSync(pairingFile, 'utf8').trim())
if (!offer) {
  throw new Error('no pairing')
}
const deviceToken = wrong ? 'x'.repeat(offer.deviceToken.length) : offer.deviceToken
const began = Date.now()
const line = (text: string): void =>
  console.log(`${((Date.now() - began) / 1000).toFixed(1)} ${text}`)
const owner = new RuntimeHostStatusOwner({
  environmentId: 'trace',
  pairingRevision: 1,
  request: async (signal) => {
    try {
      const ready = JSON.parse(
        readFileSync(readinessFile, 'utf8')
          .split('\n')
          .find((l) => l.includes('orca_server_ready')) ?? 'null'
      )
      const connection = pairedRuntimeConnectionFromOffer({
        ...offer,
        deviceToken,
        endpoint: ready.boundEndpoint
      })
      const answer = await sendRemoteRuntimeRequestOnSocket<never>(
        connection,
        'status.get',
        undefined,
        15_000,
        undefined,
        undefined,
        signal,
        ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
      )
      line(`answer ok=${answer.ok} server pid ${ready.health.pid} ${ready.health.buildVersion}`)
      return answer
    } catch (error) {
      const failed = runtimeHostStatusError(error)
      line(`answer failed: ${failed.ok ? '' : failed.error.code}`)
      return failed
    }
  },
  verified: () => false,
  publish: (s) => {
    line(
      `state ${s.verification}${s.blockedReason ? ` reason=${s.blockedReason}` : ''}${s.retired ? ' retired' : ''}`
    )
    if (s.verification === 'blocked') {
      line(
        `  set by ${new Error('trace').stack
          ?.split('\n')
          .slice(2, 6)
          .map((l) => l.trim().split(' (')[0])
          .join(' < ')}`
      )
    }
  }
})
owner.activate()
const timer = setInterval(() => {
  if (existsSync(stopFile) || owner.read().verification === 'blocked') {
    clearInterval(timer)
    line('the script closes the owner')
    owner.dispose()
    setTimeout(() => process.exit(), 200)
  } else {
    void owner.refresh({ force: true })
  }
}, 2_000)
