import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { prepareProviderRelayDirectory } from '../daemon/provider-relay/provider-relay-directory'
import { providerStartupFailureFact } from '../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import {
  launchProviderRelayFrontPin,
  pinProviderRelayFront,
  refuseUnrelayedFront
} from './provider-relay-front-pins'
import { providerRelaySpawnAbsence, type ProviderRelayRefusal } from './provider-relay-refusal'

let home = ''
beforeEach(async () => void (home = await mkdtemp(join(tmpdir(), 'orca-refusal-'))))
afterEach(() => rm(home, { recursive: true, force: true }))

/** What the chat's journal keeps, and so every reader of the chat gets, after this refusal. */
async function chatKeeps(refusal: ProviderRelayRefusal, command = process.execPath) {
  const relay = { chatKey: 'chat' }
  pinProviderRelayFront('chat', 'start-a')
  const absence = await providerRelaySpawnAbsence(refusal, command, home)
  try {
    refuseUnrelayedFront(relay, launchProviderRelayFrontPin(relay, {}), null, undefined, {
      ...refusal,
      command,
      absence
    })
  } catch (error) {
    return agentSessionFailureWords(providerStartupFailureFact(error), {
      surface: 'rejection',
      agentName: 'Claude'
    })
  }
  throw new Error('the front was not refused')
}

it('keeps the text of an error, which can name folders and secrets, out of the chat', async () => {
  for (const [code, message] of [
    ['unavailable', "ENOTDIR: not a directory, mkdir '/home/alice/daemon/chat-relay'"],
    ['unavailable', "EACCES: permission denied, mkdir '/home/alice/daemon/chat-relay'"],
    ['ENOEXEC', 'spawn /home/alice/bin/claude ENOEXEC'],
    ['unavailable', 'request failed: token=alice-secret'],
    ['unavailable', 'Relay directory is not private: /home/alice/daemon/chat-relay']
  ]) {
    expect(JSON.stringify(await chatKeeps({ code, message }))).not.toContain('alice')
  }
})

it('blames the agent only for what the agent needs', async () => {
  const missing = (path: string) => ({ code: 'ENOENT', message: `spawn ${path} ENOENT` })
  const interpreter = await chatKeeps(missing(process.execPath))
  expect(interpreter.rejection.startProblem?.reason).toBe('programMissing')
  expect((await chatKeeps(missing('claude'), 'claude')).rejection.kind).toBe('cliMissing')
  for (const command of ['claude', process.execPath]) {
    const helper = await chatKeeps(missing('/opt/orca/orca-provider-exec'), command)
    expect(helper.rejection).toMatchObject({
      kind: 'startFailed',
      startProblem: { reason: 'other' }
    })
  }
})

it.skipIf(process.platform === 'win32')('names the folder that is open to others', async () => {
  const open = join(home, 'daemon', 'chat-relay', 'provider-processes')
  await mkdir(open, { recursive: true, mode: 0o700 })
  await chmod(open, 0o755)
  const refused = await prepareProviderRelayDirectory(join(home, 'daemon')).catch((error) => error)

  const kept = await chatKeeps({ code: 'unavailable', message: refused.message })
  expect(kept.reason).toContain('The daemon/chat-relay/provider-processes folder in')
})
