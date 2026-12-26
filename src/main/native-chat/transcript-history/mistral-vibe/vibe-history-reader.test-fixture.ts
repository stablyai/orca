import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'

export async function installVibeHistoryFixture(root: string, executable = process.execPath) {
  const launches = join(root, 'reader-launches')
  const reads = join(root, 'reader-reads')
  const script = join(root, 'reader.cjs')
  await writeFile(launches, '')
  await writeFile(reads, '')
  await writeFile(
    join(root, 'vibe-app-server'),
    `#!/bin/sh\nexec ${quotePosixShell(executable)} ${quotePosixShell(script)} "$@"\n`,
    { mode: 0o700 }
  )
  await writeFile(
    script,
    `const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(launches)}, process.pid + '\\n')
const path = require('node:path')
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  let result = {}
  if (method === 'session/read') {
    const sessionId = params.sessionId
    fs.appendFileSync(${JSON.stringify(reads)}, sessionId + '\\n')
    const store = path.join(process.cwd(), 'logs/session/unified', sessionId)
    const value = fs.readFileSync(path.join(store, 'usage'), 'utf8')
    if (value === 'hold') {
      const marker = ${JSON.stringify(join(root, 'reader-ready'))}
      fs.writeFileSync(marker + '.tmp', JSON.stringify({pid:process.pid,home:process.cwd()}))
      fs.renameSync(marker + '.tmp', marker)
      setTimeout(() => {}, 8000)
      return
    }
    result = {state:{session:{id:sessionId, cwd:store, createdAt:1000, updatedAt:2000, tokenUsage:{inputTokens:Number(value),outputTokens:0}}}}
  } else if (method === 'session/history/list') result = {items:[]}
  process.stdout.write(JSON.stringify({id,result}) + '\\n')
})
`
  )
  return { launches, reads }
}
