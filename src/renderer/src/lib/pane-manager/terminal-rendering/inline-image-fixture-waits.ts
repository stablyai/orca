type Subscription = { dispose(): void }

export async function waitForFixtureWrite(
  write: () => Promise<void>,
  subscribe: (resolve: () => void) => Subscription,
  description: string
): Promise<void> {
  const event = Promise.withResolvers<void>()
  const listener = subscribe(event.resolve)
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all([write(), event.promise]),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error(description)), 5000)
      })
    ])
  } finally {
    clearTimeout(deadline)
    listener.dispose()
  }
}
