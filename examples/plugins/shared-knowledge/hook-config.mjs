import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const [provider, workspace, root = join(homedir(), '.shared-knowledge'), mode] =
  process.argv.slice(2)
if (!['claude', 'codex'].includes(provider) || !workspace || (mode && mode !== '--nightly')) {
  throw new Error('Usage: node hook-config.mjs claude|codex WORKSPACE [VAULT [--nightly]]')
}
function quote(value) {
  if (process.platform === 'win32') {
    if (/[%!"\r\n]/.test(value)) {
      throw new Error('Unsupported character in Windows hook path.')
    }
    return `"${value}"`
  }
  return `'${value.replaceAll("'", "'\\''")}'`
}
const command = [
  process.execPath,
  join(import.meta.dirname, 'hook.mjs'),
  provider,
  await realpath(workspace),
  resolve(root),
  ...(mode === '--nightly' ? ['--nightly'] : [])
]
  .map(quote)
  .join(' ')
const hooks = {}
for (const name of ['UserPromptSubmit', 'Stop']) {
  hooks[name] = [{ hooks: [{ type: 'command', command, timeout: 5 }] }]
}
console.log(JSON.stringify({ hooks }, null, 2))
