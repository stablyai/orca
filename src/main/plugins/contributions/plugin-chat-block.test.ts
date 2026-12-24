import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  readVerifiedPluginArtifact,
  verifyPluginFrameTree
} from '../panels/frame-serving/plugin-frame-integrity'
import { installTestPlugin, testPluginManifest } from '../plugin-service.test-fixture'
import { readApprovedChatBlock } from './plugin-chat-block'

it('serves only the verified renderer while the same plugin stays approved', async ({
  onTestFinished
}) => {
  const root = await mkdtemp(join(tmpdir(), 'orca-chat-block-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const fields = {
    id: 'time',
    manifestVersion: 2,
    execution: 'sandboxed-ui',
    engines: { orca: '>=1.4.316' },
    contributes: { chatBlocks: [{ language: 'timeline', entry: 'timeline.wasm' }] }
  }
  const installed = await installTestPlugin(root, fields, { 'timeline.wasm': 'abc' })
  const plugin = { ...installed, manifest: testPluginManifest(fields), isDev: false }
  let approved = true
  const service = { findApprovedPlugin: () => (approved ? plugin : null) }
  const read = () => readApprovedChatBlock(service, plugin.pluginKey, 'timeline')
  expect(await read()).toEqual(new TextEncoder().encode('abc'))

  const pending = read()
  approved = false
  expect(await pending).toBeNull()

  const digests = await verifyPluginFrameTree(plugin)
  await writeFile(join(plugin.rootDir, 'timeline.wasm'), 'def')
  await expect(
    readVerifiedPluginArtifact(plugin.rootDir, digests, 'timeline.wasm', 3)
  ).rejects.toThrow('changed since the plugin tree was verified')
})
