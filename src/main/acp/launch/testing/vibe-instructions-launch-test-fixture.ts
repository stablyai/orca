import { deliverVibeInstructions } from '../acp-instructions-vibe'

/** Launches the vibe instructions delivery for `dir`; throws unless it returns aroundSessionOpen. */
export const launchVibeFor = async (
  dir: string,
  text: string,
  env: Record<string, string> = {}
) => {
  const delivered = await deliverVibeInstructions.launch({
    text,
    file: async () => '',
    folder: async () => '',
    emptyFolder: async () => '',
    env,
    cwd: dir,
    version: null
  })
  if (!delivered?.aroundSessionOpen) {
    throw new Error('vibe delivery must always return aroundSessionOpen')
  }
  return delivered
}
