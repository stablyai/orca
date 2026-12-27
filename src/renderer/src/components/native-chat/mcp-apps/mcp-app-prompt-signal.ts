/** Asks with a signal of the prompt's own: the frame's abort withdraws it, and once the prompt
 *  settles the frame's signal holds nothing of it (the dialog keeps a listener on the signal it gets). */
export async function askWithPromptSignal<T>(
  frame: AbortSignal,
  ask: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const prompt = new AbortController()
  const withdraw = (): void => prompt.abort()
  if (frame.aborted) {
    withdraw()
  }
  frame.addEventListener('abort', withdraw, { once: true })
  try {
    return await ask(prompt.signal)
  } finally {
    frame.removeEventListener('abort', withdraw)
  }
}
