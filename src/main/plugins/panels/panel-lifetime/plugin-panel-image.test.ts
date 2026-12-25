import { describe, expect, it } from 'vitest'
import { readPluginPanelImage } from './plugin-panel-image'

const SHA = 'a'.repeat(64)
const IMAGE = { contentType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }

function dependencies(sessionPlugin: string | null) {
  const reads: [string, string][] = []
  return {
    reads,
    deps: {
      resolveComponentsPanelRoot: () => null,
      resolveComponentsPanelPlugin: () => sessionPlugin,
      readRegisteredImage: (pluginKey: string, sha256: string) => {
        reads.push([pluginKey, sha256])
        return pluginKey === 'a.plugin' ? IMAGE : null
      }
    }
  }
}

// A security boundary: the renderer names the image, main decides whose images it may see.
describe('readPluginPanelImage with registered images', () => {
  it("reads a registered image from the session's own plugin only", async () => {
    const own = dependencies('a.plugin')
    expect(
      await readPluginPanelImage(own.deps, { sessionToken: 't', path: `orca-image:${SHA}` })
    ).toEqual(IMAGE)
    const other = dependencies('b.plugin')
    expect(
      await readPluginPanelImage(other.deps, { sessionToken: 't', path: `orca-image:${SHA}` })
    ).toBeNull()
    expect(other.reads).toEqual([['b.plugin', SHA]])
  })

  it('reads nothing for a dead session or a malformed name', async () => {
    const dead = dependencies(null)
    expect(
      await readPluginPanelImage(dead.deps, { sessionToken: 't', path: `orca-image:${SHA}` })
    ).toBeNull()
    const live = dependencies('a.plugin')
    for (const path of [
      `orca-image:${SHA.slice(1)}`,
      `orca-image:${SHA.toUpperCase()}`,
      'data:image/png;base64,AA'
    ]) {
      expect(await readPluginPanelImage(live.deps, { sessionToken: 't', path })).toBeNull()
    }
    expect(dead.reads).toEqual([])
    expect(live.reads).toEqual([])
  })
})
