import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import {
  composeNativeChatVisualPage,
  readNativeChatVisualImages
} from '../../../shared/native-chat/visuals/native-chat-visual-image-loading'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
vi.mock('../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreeGraph: vi.fn(async () => [])
}))
import { readNativeChatVisualImageFile } from './native-chat-visual-image-read'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
const store = {
  getRepos: () => [],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
} as unknown as Store

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(1000, 7)
])
const LABELS = {
  not_found: 'missing',
  not_an_image: 'not image',
  too_large: 'big',
  unavailable: 'gone'
}

let root: string
let folder: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'visual-images-'))
  folder = join(root, 'scratch')
  await mkdir(join(folder, 'shots'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('visual image reads', () => {
  it('never sends bytes that are not an image, whatever the name or link says', async () => {
    const secret = join(root, 'id_rsa')
    await writeFile(secret, '-----BEGIN OPENSSH PRIVATE KEY-----\n')
    await writeFile(join(folder, 'renamed.png'), '-----BEGIN OPENSSH PRIVATE KEY-----\n')
    // Windows may refuse to create a file symlink without developer mode.
    const linked = await symlink(secret, join(folder, 'linked.png')).then(
      () => ['linked.png'],
      () => []
    )
    for (const src of ['renamed.png', join(folder, 'renamed.png'), ...linked]) {
      const read = await readNativeChatVisualImageFile({ folder, src, store })
      expect(read.ok).toBe(false)
      expect(read).not.toHaveProperty('base64')
    }
  })

  it("keeps a chats-only teammate to the chat's own folder", async () => {
    const outside = join(root, 'private.png')
    await writeFile(outside, PNG)
    await writeFile(join(folder, 'shots', 'a.png'), PNG)
    const read = (src: string) =>
      readNativeChatVisualImageFile({ folder, src, store, scratchOnly: true })
    expect(await read(outside)).toEqual({ ok: false, error: 'denied' })
    expect(await read('shots/a.png')).toMatchObject({ ok: true, mimeType: 'image/png' })
  })

  it('pages a large image for remote callers and the pages join into the same bytes', async () => {
    await writeFile(join(folder, 'shots', 'a.png'), PNG)
    const absolute = join(root, 'elsewhere.png')
    await writeFile(absolute, PNG)
    const html = `<!-- "shots/a.png" --><img alt="shots/a.png" src="shots/a.png"><div style="background:url('${absolute}')"></div><p>"shots/a.png"</p><script>const shots = ['${pathToFileURL(absolute).href}', '${absolute}']</script><img src="gone.png">`
    const images = await readNativeChatVisualImages({
      html,
      call: (params) =>
        readNativeChatVisualImageFile({ folder, store, windowBytes: 300, ...params }),
      previous: () => undefined,
      wanted: () => true
    })
    if (images === 'abandoned') {
      throw new Error('abandoned')
    }
    const inlined = { html: composeNativeChatVisualPage(html, images, LABELS) }
    const dataUri = `data:image/png;base64,${PNG.toString('base64')}`
    expect(inlined.html.split(dataUri)).toHaveLength(4)
    // Comments, text, captions and plain paths in scripts are left as written.
    expect(inlined.html).toContain('<!-- "shots/a.png" --><img alt="shots/a.png"')
    expect(inlined.html).toContain(
      `<p>"shots/a.png"</p><script>const shots = ['data:image/png;base64,`
    )
    expect(inlined.html).toContain(`', '${absolute}']</script>`)
    expect(inlined.html).toMatch(/<img src="data:image\/svg\+xml;charset=utf-8,[^"]+">$/)
  })

  it('keeps literal entity filenames separate from CSS attributes through real host reads', async () => {
    await writeFile(join(folder, 'a&b.png'), PNG)
    await writeFile(join(folder, 'ordinary.png'), PNG)
    await writeFile(join(folder, 'plot 2.png'), PNG)

    // Older callers still send raw attribute text and need the original ampersand fallback.
    expect(
      await readNativeChatVisualImageFile({ folder, src: 'a&amp;b.png', store })
    ).toMatchObject({ ok: true, base64: PNG.toString('base64') })
    expect(
      await readNativeChatVisualImageFile({
        folder,
        src: 'a&amp;b.png',
        literalAmpersands: true,
        store
      })
    ).toEqual({ ok: false, error: 'not_found' })
    expect(
      await readNativeChatVisualImageFile({
        folder,
        src: 'plot%202.png',
        literalAmpersands: true,
        store
      })
    ).toMatchObject({ ok: true, base64: PNG.toString('base64') })

    const html = [
      '<img src="a&amp;amp;b.png">',
      '<div style="background:url(a&amp;b.png)"></div>',
      '<img src="ordinary.png">',
      '<style>.raw { background:url(a&amp;b.png) }</style>'
    ].join('')
    const readPage = () =>
      readNativeChatVisualImages({
        html,
        call: (params) =>
          readNativeChatVisualImageFile({
            folder,
            store,
            scratchOnly: true,
            windowBytes: 300,
            ...params
          }),
        previous: () => undefined,
        wanted: () => true
      })
    const missing = await readPage()
    if (missing === 'abandoned') {
      throw new Error('abandoned')
    }
    const ordinaryUri = `data:image/png;base64,${PNG.toString('base64')}`
    expect(missing.reads.get('a&amp;b.png')).toEqual({ ok: false, reason: 'not_found' })
    expect(missing.reads.get('a&b.png')).toMatchObject({ ok: true, uri: ordinaryUri })
    expect(missing.reads.get('ordinary.png')).toMatchObject({ ok: true, uri: ordinaryUri })
    const composed = composeNativeChatVisualPage(html, missing, LABELS)
    expect(composed).toMatch(/^<img src="data:image\/svg\+xml;charset=utf-8,/)
    expect(composed.split(ordinaryUri)).toHaveLength(3)

    const literal = Buffer.from(PNG)
    literal[literal.length - 1] = 23
    await writeFile(join(folder, 'a&amp;b.png'), literal)
    const present = await readPage()
    if (present === 'abandoned') {
      throw new Error('abandoned')
    }
    const literalUri = `data:image/png;base64,${literal.toString('base64')}`
    expect(present.reads.get('a&amp;b.png')).toMatchObject({ ok: true, uri: literalUri })
    expect(present.reads.get('a&b.png')).toMatchObject({ ok: true, uri: ordinaryUri })
    expect(composeNativeChatVisualPage(html, present, LABELS)).toBe(
      `<img src="${literalUri}"><div style="background:url(${ordinaryUri})"></div><img src="${ordinaryUri}"><style>.raw { background:url(${literalUri}) }</style>`
    )
  })
})
