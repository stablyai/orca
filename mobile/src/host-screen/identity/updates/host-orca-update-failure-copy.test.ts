import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  updaterCodedMessage,
  type UpdaterFailureCode
} from '../../../../../src/shared/updater/updater-failure-copy'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { hostUpdaterFailureText } from './host-orca-update-failure-copy'
import { readSnapshot } from './host-orca-update-transport'

const zhHant: Record<string, string> = JSON.parse(
  readFileSync(new URL('../../../i18n/locales/zh-Hant.json', import.meta.url), 'utf8')
).host.updates.failure

const english = (_key: string, fallback: string, options?: object): string =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(Reflect.get(options ?? {}, name)))
const chinese = (key: string, fallback: string, options?: object): string =>
  english(key, zhHant[key.replace('host.updates.failure.', '')] ?? fallback, options)

function computerReporting(status: unknown): RpcClient {
  const support = { installMode: 'supervised-headless-serve', automatic: true, reason: 'available' }
  const result = { appVersion: '1.0.0', runtimeId: 'r1', support, status }
  const client = {
    sendRequest: async (method: string) => ({ id: method, ok: true, result }),
    getState: () => 'connected',
    notifyForeground: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readSnapshot only sends one request.
  return client as unknown as RpcClient
}

const CODES: UpdaterFailureCode[] = [
  'restartToInstallFailedMac',
  'installerStartFailed',
  'runningInstancesCheckFailed',
  'serveRestartPrepareFailed',
  'serveNotSupervised',
  'serveUpdateIncomplete'
]
const REASON = { reason: 'Could not invoke the native updater.' }

describe('host Orca update failure copy', () => {
  it('keeps the code and params a computer sends on an updater failure', async () => {
    const coded = updaterCodedMessage('serveUpdateIncomplete', REASON)
    const snapshot = await readSnapshot(computerReporting({ state: 'error', ...coded }), 1_000)
    expect(snapshot.status).toEqual({ state: 'error', ...coded })
    expect(hostUpdaterFailureText(coded, chinese)).toBe(`伺服器更新未完成：${REASON.reason}`)
  })

  it('reads an older host and malformed codes as the host English', async () => {
    const message = 'Could not start the update installer. Orca remains open.'
    for (const status of [
      { state: 'error', message },
      { state: 'error', message, messageCode: 7, messageParams: { reason: { nested: true } } }
    ]) {
      const snapshot = await readSnapshot(computerReporting(status), 1_000)
      expect(snapshot.status).toEqual({ state: 'error', message })
    }
    const numeric = { state: 'error', message, messageCode: 'x', messageParams: { count: 3 } }
    const snapshot = await readSnapshot(computerReporting(numeric), 1_000)
    expect(snapshot.status).toMatchObject({ messageParams: { count: 3 } })
  })

  it.each(CODES)('words %s in the phone language with byte-identical English', (code) => {
    const coded = updaterCodedMessage(code, REASON)
    expect(hostUpdaterFailureText(coded, english)).toBe(coded.message)
    expect(zhHant[code]).toBeDefined()
    expect(hostUpdaterFailureText(coded, chinese)).not.toBe(coded.message)
  })

  it('falls back to the host English for an unknown code or a missing reason', () => {
    const message = 'The server update did not complete: x'
    expect(hostUpdaterFailureText({ message, messageCode: 'serveUpdateIncomplete' }, chinese)).toBe(
      message
    )
    expect(hostUpdaterFailureText({ message, messageCode: 'newerHostCode' }, chinese)).toBe(message)
  })
})
