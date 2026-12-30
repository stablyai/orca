// What the app reads for its own pages, by action.
const APP_VALUES = {
  'notification-permission': {
    granted: true,
    status: 'granted',
    canAskAgain: true,
    authorizationReflectsUserChoice: true
  },
  'notification-preference': { enabled: true },
  'notification-delivery': {
    onlyWhenDesktopAway: false,
    onlyWhenAgentNeedsInput: false,
    sound: true,
    suppressWhileViewing: true
  },
  'phone-speech': { status: 'ready', downloaded: null },
  'speech-preference': 'automatic'
}

/** Answers the native verbs a page calls, as one phone would; undefined leaves the call to the mock host. */
export function createNativeVerbAnswers() {
  const deviceStore = new Map()

  function storeRows(params = {}) {
    const table = params.table ?? 'cache'
    if (params.action === 'read') {
      const keys = Array.isArray(params.keys) ? params.keys : []
      return { values: keys.map((key) => deviceStore.get(`${table}:${key}`) ?? null), deferred: [] }
    }
    if (params.action !== 'write') {
      return undefined
    }
    for (const op of params.ops ?? []) {
      const storeKey = `${table}:${op.key}`
      if (op.value === null) {
        deviceStore.delete(storeKey)
      } else {
        deviceStore.set(storeKey, op.value)
      }
    }
    return { written: true }
  }

  const answers = {
    'native.store.rows': storeRows,
    'native.storage.read': () => ({ value: null }),
    'native.pairings.installations': () => ({ installationIds: [] }),
    'native.clipboard.write': () => ({ written: true }),
    'native.clipboard.read': () => ({ value: '' }),
    'native.speech.act': ({ action, locale }) =>
      action === 'status' ? { status: 'unsupported', locale, preference: 'automatic' } : undefined,
    'native.a11y.announce': () => ({ announced: true }),
    'native.link.open': () => ({ opened: true }),
    'native.app.act': ({ action }) => ({ done: true, value: APP_VALUES[action] })
  }
  return ({ method, params }) => answers[method]?.(params)
}
