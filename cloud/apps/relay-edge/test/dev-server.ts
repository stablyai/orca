// What the local suites need to start wrangler dev. .dev.vars is one file per checkout and overrides
// wrangler's own vars, so one left behind misconfigures the next suite, and two suites that write
// it must not run at once in one checkout.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'

const DEV_VARS = new URL('../.dev.vars', import.meta.url)

// Returns the undo: the file as it was before, or none. Also undone if the suite stops early.
export function writeDevVars(lines: string[]): () => void {
  const before = existsSync(DEV_VARS) ? readFileSync(DEV_VARS) : null
  let undone = false
  const undo = () => {
    if (undone) {
      return
    }
    undone = true
    if (before) {
      writeFileSync(DEV_VARS, before)
    } else {
      rmSync(DEV_VARS, { force: true })
    }
  }
  process.once('exit', undo)
  process.once('SIGINT', () => process.exit(130))
  process.once('SIGTERM', () => process.exit(143))
  writeFileSync(DEV_VARS, lines.join('\n'))
  return undo
}

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}
