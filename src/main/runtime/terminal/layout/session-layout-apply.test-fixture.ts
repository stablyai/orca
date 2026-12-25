// Apply layout record patches to plain session maps as Store does, including main-owned chat tabs.

/** Main queues a host's chat tab commands; this lets them land. */
export const chatTabCommandsSettled = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0))
