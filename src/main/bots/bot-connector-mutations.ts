// Reserve the Orca bot and (when known) the remote identity together before entering the
// catalog queue. Slow teardown on another bot must not prevent an administrator releasing a socket.
const tails = new Map<string, Promise<void>>()
export function changeConnection<T>(
  botId: string,
  wecomBotId: string | null,
  work: () => Promise<T>
): Promise<T> {
  const keys = [`bot:${botId}`]
  if (wecomBotId) {
    keys.push(`wecom:${wecomBotId}`)
  }
  const result = Promise.all(keys.map((key) => tails.get(key) ?? Promise.resolve())).then(work)
  const release = () => {
    for (const key of keys) {
      if (tails.get(key) === tail) {
        tails.delete(key)
      }
    }
  }
  const tail = result.then(release, release)
  for (const key of keys) {
    tails.set(key, tail)
  }
  return result
}
