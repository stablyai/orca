import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readPluginChatActivity } from './plugin-chat-activity'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'

it('keeps chat activity confined to the exact MCP server declared by the plugin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-activity-'))
  try {
    const manifest = pluginManifestSchema.parse({
      manifestVersion: 2,
      execution: 'declarative',
      publisher: 'example',
      id: 'notes',
      name: 'Notes',
      version: '1.0.0',
      engines: { orca: '>=1.4.276' },
      contributes: { mcpServers: [{ name: 'my_notes', command: 'notes' }] }
    })
    const path = join(root, 'chat-activity.json')
    const save = async (server: string) => {
      await writeFile(
        path,
        JSON.stringify({ version: 1, tools: [{ server, tool: 'read', label: 'Find note' }] })
      )
      return readPluginChatActivity(root, manifest)
    }
    expect((await save('my_notes'))?.activity.tools).toEqual([
      { server: 'my_notes', tool: 'read', label: 'Find note' }
    ])
    expect(await save('my-notes')).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
