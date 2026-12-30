// Clears a deleted bot's saved WeCom data without starting the (possibly disabled) connector host.
import { dirname, join } from 'node:path'
import { WeComCredentialStore } from './wecom-credential-store'
import { WeComStateStore } from './wecom-state-store'

/** One load-purge-write per state file, so two cleanups cannot restore each other's records. */
const cleanups = new Map<string, Promise<unknown>>()

function serialized<T>(path: string, run: () => Promise<T>): Promise<T> {
  const previous = cleanups.get(path) ?? Promise.resolve()
  const result = previous.then(run, run)
  const chain = result.then(
    () => undefined,
    () => undefined
  )
  cleanups.set(path, chain)
  void chain.then(() => {
    if (cleanups.get(path) === chain) {
      cleanups.delete(path)
    }
  })
  return result
}

async function forgetSavedIds(credentialFilePath: string, botId: string): Promise<string[]> {
  const credentials = new WeComCredentialStore(credentialFilePath)
  const stored = await credentials.getBotsForBot(botId)
  if (stored.length === 0) {
    return []
  }
  const state = new WeComStateStore(join(dirname(credentialFilePath), 'state.json'))
  await state.load()
  for (const { wecomBotId } of stored) {
    state.purgeBot(wecomBotId)
  }
  // A failed or unsupported snapshot must not report completion: credentials stay for a retry.
  await state.flush({ throwOnError: true })
  await state.close()
  await credentials.deleteBotsForBot(botId)
  return stored.map(({ wecomBotId }) => wecomBotId)
}

export function forgetSavedWecomBot(credentialFilePath: string, botId: string): Promise<string[]> {
  return serialized(join(dirname(credentialFilePath), 'state.json'), () =>
    forgetSavedIds(credentialFilePath, botId)
  )
}
