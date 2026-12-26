import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const directory = join(import.meta.dirname, 'dist')
const vault = resolve(process.argv[2] ?? join(homedir(), '.shared-knowledge'))
const server = {
  name: 'shared-knowledge',
  command: process.execPath,
  args: [join(import.meta.dirname, 'server.mjs'), vault]
}

// Orca starts stdio servers from different working directories depending on the agent.
const manifest = {
  manifestVersion: 2,
  execution: 'trusted-worker',
  pluginApi: 1,
  main: 'worker.mjs',
  id: server.name,
  name: 'Shared Knowledge',
  description:
    'Edit shared instructions, browse cited handoffs and exchange Markdown notes through MCP.',
  version: '0.4.0',
  engines: { orca: '>=1.4.291' },
  contributes: {
    mcpServers: [server],
    panels: [
      {
        id: 'knowledge',
        title: '共享知识库',
        icon: 'book',
        entry: 'panel.html',
        whenHidden: 'keep'
      }
    ]
  }
}

await mkdir(directory, { recursive: true })
for (const name of ['worker.mjs', 'distill.mjs', 'notes.mjs', 'knowledge.mjs', 'panel.html']) {
  await copyFile(join(import.meta.dirname, name), join(directory, name))
}
await writeFile(join(directory, 'root.mjs'), `export default ${JSON.stringify(vault)}\n`)
await writeFile(join(directory, 'orca-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log('Orca development folder:', directory)
console.log('Shared notes:', vault)
