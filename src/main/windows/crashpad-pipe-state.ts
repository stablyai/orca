import { readdir } from 'node:fs/promises'

const PIPE_DIRECTORY = '\\\\.\\pipe\\'
type CrashpadPipeState = 'present' | 'missing' | 'unknown'

// Crashpad closes the browser's copy after launch. A surviving pipe cannot prove responsiveness.
export async function readCrashpadPipeState(
  pipe = process.env.CHROME_CRASHPAD_PIPE_NAME
): Promise<CrashpadPipeState> {
  const prefix = `${PIPE_DIRECTORY}crashpad_${process.pid}_`
  if (!pipe?.startsWith(prefix) || pipe.length === prefix.length) {
    return 'unknown'
  }
  const name = pipe.slice(PIPE_DIRECTORY.length).toLowerCase()
  let timer: NodeJS.Timeout | undefined
  try {
    const entries = await Promise.race([
      readdir(PIPE_DIRECTORY),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 500)
      })
    ])
    if (!entries) {
      return 'unknown'
    }
    return entries.some((entry) => entry.toLowerCase() === name) ? 'present' : 'missing'
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}
