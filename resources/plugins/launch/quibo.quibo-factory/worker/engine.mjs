import { createEngineClient } from './quibo-engine-client.mjs'
import { createEngineReader, readEngineToken } from './quibo-core.mjs'
import { openReader } from './reader.mjs'

/**
 * The orgs engine, used when the `engineUrl` setting is filled in.
 * @param {import('orca/worker').OrcaWorker} orca
 */
export function createEngineSource(orca) {
  let current = null
  let revision = 0
  const listeners = new Set()

  async function setting(key) {
    return String((await orca.settings.get(key)) ?? '').trim()
  }

  function close() {
    if (!current) {
      return
    }
    // Detached first: closing reports `offline`, which would be read as the next org's state.
    current.detach.forEach((off) => off())
    current.client.close()
    current = null
    revision += 1
  }

  /** Which org is open; card ids like T-1 repeat across orgs. Empty without an engine. */
  async function organisation() {
    const url = await setting('engineUrl')
    return url ? `${url} ${await setting('engineTokenFile')}` : ''
  }

  /** Null when no engine is configured. An unreachable one fails on its first call. */
  async function client() {
    const asked = await organisation()
    const url = await setting('engineUrl')
    if (!url) {
      close()
      return null
    }
    const token = await readEngineToken(await setting('engineTokenFile'))
    // A switch while the token was read must not bring the previous org's client back.
    if ((await organisation()) !== asked) {
      return client()
    }
    const key = `${url}\n${token}`
    if (current?.key !== key) {
      close()
      const next = createEngineClient({ url, token, version: 'factory-plugin' })
      const detach = [
        next.onEvent(() => (revision += 1)),
        next.onState((state) => listeners.forEach((listener) => listener(state)))
      ]
      current = { key, client: next, detach }
    }
    const { client: used } = current
    await used.connect().catch(() => {})
    return used
  }

  return {
    client,
    organisation,
    async configured() {
      return Boolean(await setting('engineUrl'))
    },
    /** Sample data wins over the engine, as it does over the factory. */
    async openTickets(envFile, sample) {
      const engine = sample ? null : await client()
      return engine ? createEngineReader(engine) : openReader(envFile, sample)
    },
    /** Grows with every engine event and org switch, so panels reload without polling the list. */
    revision: () => revision,
    onState(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

/** Engine errors are written for people; anything else may quote a secret. */
export function isEngineError(error) {
  return error?.name === 'EngineError' || error?.name === 'EngineSettingsError'
}
