// The `orca` a benchmarked plain agent runs. Bundled against the checkout under test, so its guide,
// help and argument checks are that checkout's own.
import { createHash } from 'node:crypto'
import { record } from './plain-agent-eval-state'
// Resolved by the bundler to the checkout under test.
import { runCliMain } from 'arm:cli-main'

const argv = process.argv.slice(2)
let printed = 0
const hash = createHash('sha256')
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
  printed += chunk.length
  hash.update(chunk)
  return Reflect.apply(write, process.stdout, [chunk, ...rest])
}

process.on('exit', (code) => {
  const help = argv.includes('--help') || argv.includes('-h') || argv[0] === 'help'
  record({ kind: 'argv', argv, printed, code, help, sha: hash.digest('hex') })
})

// The stand-in plays the paired server itself; the real CLI would look the name up on this computer.
const at = argv.indexOf('--environment')
const asked = [...argv]
if (at !== -1 && !argv.includes('--on')) {
  const [, name] = asked.splice(at, 2)
  if (name && name !== 'local') {
    process.env.ORCA_EVAL_REMOTE = name === 'env-build' ? 'build' : name
  }
}

void runCliMain(asked, process.cwd())
