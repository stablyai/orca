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
    'native.clipboard.write': () => ({ ok: true }),
    'native.clipboard.read': () => ({ text: '' }),
    'native.speech.act': () => ({ status: 'unsupported' }),
    'native.a11y.announce': () => ({ ok: true }),
    'native.link.open': () => ({ opened: true }),
    'native.app.act': () => ({ done: true })
  }
  return ({ method, params }) => answers[method]?.(params)
}
