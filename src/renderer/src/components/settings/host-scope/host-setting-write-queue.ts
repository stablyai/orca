const writes = new Map<string, Promise<unknown>>()

/** Read inside the queue so independent controls cannot overwrite each other's saved fields. */
export async function updateLatestHostSetting<T>(args: {
  environmentId: string
  settingKey: string
  read: () => Promise<T>
  update: (current: T) => T
  write: (value: T) => Promise<void>
}): Promise<void> {
  const key = JSON.stringify([args.environmentId, args.settingKey])
  const previous = writes.get(key) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      await args.write(args.update(await args.read()))
    })
  writes.set(key, next)
  try {
    await next
  } finally {
    if (writes.get(key) === next) {
      writes.delete(key)
    }
  }
}
