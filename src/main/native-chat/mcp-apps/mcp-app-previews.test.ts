import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store'
import {
  getAgentSessionAttachmentClaimer,
  getAgentSessionAttachmentStore,
  setAgentSessionAttachmentStore
} from '../agent-session-attachments/agent-session-attachment-store-registry'
import { agentSessionAttachmentStoreRoot } from '../agent-session-attachments/agent-session-attachment-references'
import {
  hasSuccessfulMcpAppResult,
  finishMcpAppSnapshot,
  captureMcpAppSnapshot,
  encodeMcpAppCall,
  readMcpAppSnapshot
} from './mcp-app-snapshot'
import { recordDocumentResult } from './mcp-app-verified-documents'
import { McpAppCaptureQueue } from './mcp-app-capture-queue'
import { indexMcpAppHtml, readMcpAppHtmlRange } from './mcp-app-html-ranges'
import { McpAppPreviews, resolveMcpAppCompletion, trackMcpAppPublication } from './mcp-app-previews'

it('never attaches a late preview after its row has completed', async () => {
  const previews = new McpAppPreviews()
  const app = {
    server: 's',
    tool: 't',
    snapshotPath: 'gone',
    documentPath: 'gone',
    resourceUri: 'ui://example'
  }
  const delayed = Promise.withResolvers<typeof app>()
  const attached: string[] = []
  const ready = Promise.withResolvers<void>()
  previews.start(
    'a',
    () => delayed.promise,
    () => attached.push('a')
  )
  previews.start(
    'b',
    () => delayed.promise,
    () => {
      attached.push('b')
      ready.resolve()
    }
  )
  const finished = previews.finish('a', null, 'cancelled', async () => null)
  await finished
  delayed.resolve(app)
  await ready.promise
  expect(attached).toEqual(['b'])
})

it('keeps oversized results unavailable and distinct from cancellation', () => {
  const input = { text: 'x'.repeat(3145693) }
  expect(encodeMcpAppCall({ input, result: null })).toBeNull()
  const smaller = { text: input.text.slice(150) }
  expect(encodeMcpAppCall({ input: smaller, result: null })).not.toBeNull()
  const encoded = encodeMcpAppCall({
    input: smaller,
    result: { content: [{ type: 'text', text: 'y'.repeat(256) }] }
  })
  expect(encoded?.cancelled).toBe(false)
  expect(JSON.parse(encoded!.bytes.toString())).toEqual({
    input: null,
    unavailable: true,
    result: {
      isError: true,
      content: [{ type: 'text', text: 'The tool result exceeds the app size limit.' }]
    }
  })
})

it('never hands a completed call to a different guest, even during preview capture', async () => {
  const previews = new McpAppPreviews()
  const preview = {
    server: 'server',
    tool: 'show',
    resourceUri: 'ui://first',
    viewId: 'first',
    documentPath: 'first.html',
    snapshotPath: 'first.json',
    revision: 'r1'
  }
  const selected = {
    ...preview,
    resourceUri: 'ui://second',
    viewId: 'second',
    documentPath: 'second.html',
    snapshotPath: 'second.json',
    revision: 'r2'
  }
  const loading = Promise.withResolvers<typeof preview>()
  previews.start(
    'call',
    () => loading.promise,
    () => {}
  )
  const finished = previews.finish(
    'call',
    { content: [] },
    undefined,
    async () => selected,
    selected
  )
  expect(await finished).toEqual(selected)
  loading.resolve(preview)

  const ready = Promise.withResolvers<void>()
  previews.start(
    'published',
    async () => preview,
    () => ready.resolve()
  )
  await ready.promise
  const terminal = previews.completing('published')
  if (!terminal) {
    throw new Error('Missing published preview')
  }
  const replacement = { ...selected, server: 'other', resourceUri: preview.resourceUri }
  const blocked = Promise.withResolvers<typeof replacement>()
  const replacing = previews.finish(
    'published',
    { content: [] },
    undefined,
    () => blocked.promise,
    replacement
  )
  expect((await resolveMcpAppCompletion(terminal)).previewState).toBe('unavailable')
  blocked.resolve(replacement)
  expect(await replacing).toEqual(replacement)

  const published = Promise.withResolvers<typeof preview>()
  previews.start(
    'retry',
    async () => preview,
    (app) => published.resolve({ ...preview, ...app })
  )
  const original = await published.promise
  const pending = previews.completing('retry')!
  await expect(
    previews.finish(
      'retry',
      { content: [] },
      undefined,
      async () => {
        throw new Error('read failed')
      },
      selected
    )
  ).rejects.toThrow('read failed')
  expect((await resolveMcpAppCompletion(original)).previewState).toBe('unavailable')
  expect((await resolveMcpAppCompletion(pending)).previewState).toBe('unavailable')
})

it('terminates published previews on settlement or loss of the snapshot store', async () => {
  const previews = new McpAppPreviews()
  const app = {
    server: 's',
    tool: 't',
    snapshotPath: 'gone',
    documentPath: 'gone',
    resourceUri: 'ui://example',
    viewId: 'v',
    revision: 'running'
  }
  const seen: unknown[] = []
  for (const key of ['settled', 'lost']) {
    const attached = Promise.withResolvers<void>()
    previews.start(
      key,
      async () => app,
      (value) => {
        seen.push(value)
        attached.resolve()
      }
    )
    await attached.promise
  }
  const lost = await previews.finish('lost', { content: [] }, undefined, async () => null)
  previews.cancelAll()
  previews.cancelAll()
  expect(seen).toHaveLength(3)
  expect(lost).toMatchObject({ viewId: 'v', previewState: 'unavailable' })
  expect(lost?.cancelled).toBeUndefined()
  expect(seen[2]).toMatchObject({
    viewId: 'v',
    cancelled: true,
    revision: expect.not.stringMatching(/^running$/)
  })
})

it('keeps background previews through root settlement and cancels them at session end', async () => {
  const previews = new McpAppPreviews()
  const cancelled: string[] = []
  for (const key of ['root', 'child']) {
    const ready = Promise.withResolvers<void>()
    previews.start(
      key,
      async () => ({
        server: 's',
        tool: 't',
        snapshotPath: 'missing',
        documentPath: 'missing',
        resourceUri: 'ui://demo'
      }),
      (app) => {
        if (app.cancelled) {
          cancelled.push(key)
        }
        ready.resolve()
      },
      key === 'child'
    )
    await ready.promise
  }
  previews.cancelAll('root')
  expect(cancelled).toEqual(['root'])
  expect(previews.current('child')).toBeDefined()
  previews.cancelAll('session')
  expect(cancelled).toEqual(['root', 'child'])
})

it('leaves the first completed row terminal when the final rewrite cannot land', async () => {
  const previews = new McpAppPreviews()
  const ready = Promise.withResolvers<void>()
  previews.start(
    'call',
    async () => ({
      server: 's',
      tool: 't',
      snapshotPath: 'missing',
      documentPath: 'missing',
      resourceUri: 'ui://demo',
      viewId: 'view',
      revision: 'running'
    }),
    () => ready.resolve()
  )
  await ready.promise
  const saved = previews.completing('call')
  if (!saved) {
    throw new Error('Missing completion')
  }
  const submitted = previews.finish('call', { content: [] }, undefined, async () => null)
  expect(saved.revision).not.toBe('running')
  expect(await submitted).toEqual(saved)
  expect(await resolveMcpAppCompletion(saved)).toMatchObject({
    previewState: 'unavailable',
    viewId: 'view'
  })
})

it('settles the original revision even when no cancellation write lands', async () => {
  const previews = new McpAppPreviews()
  const ready = Promise.withResolvers<void>()
  previews.start(
    'key',
    async () => ({
      server: 's',
      tool: 't',
      snapshotPath: 'missing',
      documentPath: 'missing',
      resourceUri: 'ui://demo',
      viewId: 'cancelled-view',
      revision: 'refused-write'
    }),
    () => ready.resolve()
  )
  await ready.promise
  const original = previews.current('key')
  if (!original) {
    throw new Error('Missing preview')
  }
  expect((await resolveMcpAppCompletion(original)).previewState).toBe('running')
  previews.cancelAll()
  expect((await resolveMcpAppCompletion(original)).cancelled).toBe(true)
  const orphan = await resolveMcpAppCompletion({ ...original, revision: 'after-restart' })
  expect(orphan.cancelled).toBeUndefined()
  expect(orphan.previewState).toBe('unavailable')
})

it('publishes a distinct readable revision after a reader consumed the terminal fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-app-revision-'))
  const previous = getAgentSessionAttachmentStore()
  const claimer = getAgentSessionAttachmentClaimer()
  try {
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(dir), {
        hasSession: () => true
      })
    )
    const previews = new McpAppPreviews()
    const ready = Promise.withResolvers<void>()
    const app = await captureMcpAppSnapshot(
      { server: 's', tool: 't', resourceUri: 'ui://demo', input: {}, result: null },
      async () => ({
        contents: [
          {
            mimeType: 'text/html;profile=mcp-app',
            text: '<p>Demo</p>',
            _meta: { ui: { csp: { resourceDomains: ['https://cdn.example.com'] } } }
          }
        ]
      })
    )
    if (!app) {
      throw new Error('Missing app')
    }
    previews.start(
      'call',
      async () => app,
      () => ready.resolve()
    )
    await ready.promise
    const fallback = previews.completing('call')
    if (!fallback) {
      throw new Error('Missing fallback')
    }
    expect((await readMcpAppSnapshot(await resolveMcpAppCompletion(fallback)))?.unavailable).toBe(
      true
    )
    const result = { content: [{ type: 'text', text: 'complete' }] }
    const saving = previews.finish('call', result, undefined, async () => null)
    expect((await resolveMcpAppCompletion(fallback)).previewState).toBe('running')
    expect((await resolveMcpAppCompletion({ ...app, previewState: 'running' })).previewState).toBe(
      'running'
    )
    const saved = await saving
    const published = trackMcpAppPublication(fallback.viewId!)
    expect((await resolveMcpAppCompletion({ ...app, previewState: 'running' })).previewState).toBe(
      'running'
    )
    expect((await resolveMcpAppCompletion(fallback)).previewState).toBe('running')
    published()
    if (!saved) {
      throw new Error('Missing saved result')
    }
    expect((await resolveMcpAppCompletion(fallback)).previewState).toBe('unavailable')
    expect(await resolveMcpAppCompletion(saved)).toEqual(saved)
    expect(saved.viewId).toBe(fallback.viewId)
    expect(saved.revision).not.toBe(fallback.revision)
    expect(await readMcpAppSnapshot(saved, false)).toMatchObject({ input: {}, result, html: '' })
    expect((await readMcpAppSnapshot(app))?.input).toBeNull()
    const failed = await finishMcpAppSnapshot(app, { ...result, isError: true })
    if (!failed) {
      throw new Error('Missing diagnostic snapshot')
    }
    expect(await hasSuccessfulMcpAppResult(app)).toBe(false)
    expect((await readMcpAppSnapshot(failed))?.input).toBeNull()
    expect(await hasSuccessfulMcpAppResult(failed)).toBe(false)
    expect(await hasSuccessfulMcpAppResult(saved)).toBe(true)
    const row = { sessionId: 's', itemId: 'item' }
    const metadata = { ...row, itemId: 'metadata' }
    await readMcpAppSnapshot(saved, false, metadata)
    await readMcpAppSnapshot(saved, true, row)
    const validResult = await readFile(saved.snapshotPath)
    await writeFile(saved.snapshotPath, '{')
    expect(await finishMcpAppSnapshot(app, result)).toBeNull()
    expect(await readMcpAppSnapshot(saved, true, metadata)).toBeNull()
    expect(await readMcpAppSnapshot(saved, true, row)).toMatchObject({
      html: '<p>Demo</p>',
      csp: { resourceDomains: ['https://cdn.example.com'] },
      input: null,
      unavailable: true,
      result: { isError: true }
    })
    expect(await hasSuccessfulMcpAppResult(saved, metadata, 'resource')).toBe(false)
    expect(await hasSuccessfulMcpAppResult(saved, metadata)).toBe(false)
    expect(await hasSuccessfulMcpAppResult(saved, row)).toBe(false)
    expect(await hasSuccessfulMcpAppResult(saved, row, 'resource')).toBe(true)
    const store = getAgentSessionAttachmentStore()!
    for (let i = 0; i < 257; i++) {
      recordDocumentResult(store, { ...row, itemId: String(i) }, saved, { html: 'other' })
    }
    expect(await hasSuccessfulMcpAppResult(saved, row, 'resource')).toBe(true)
    expect(await hasSuccessfulMcpAppResult(saved, row)).toBe(false)
    await writeFile(saved.documentPath, '<p>Changed</p>')
    expect(await hasSuccessfulMcpAppResult(saved, row)).toBe(false)
    await writeFile(saved.documentPath, '<p>Demo</p>')
    expect(await hasSuccessfulMcpAppResult({ ...saved, revision: 'other' }, row, 'resource')).toBe(
      false
    )
    expect(
      await hasSuccessfulMcpAppResult({ ...saved, viewId: 'replacement' }, row, 'resource')
    ).toBe(false)
    expect(await hasSuccessfulMcpAppResult(saved, { ...row, sessionId: 'other' }, 'resource')).toBe(
      false
    )
    await writeFile(saved.snapshotPath, JSON.stringify({ result: { content: [], isError: true } }))
    expect(await hasSuccessfulMcpAppResult(saved, row)).toBe(false)
    await writeFile(saved.snapshotPath, '{')
    expect(await hasSuccessfulMcpAppResult(saved, row, 'resource')).toBe(false)
    const validPreview = await readFile(app.snapshotPath)
    await writeFile(app.snapshotPath, '{')
    expect(await readMcpAppSnapshot(fallback, false)).toMatchObject({
      input: null,
      unavailable: true
    })
    expect(await readMcpAppSnapshot({ ...app, cancelled: true }, false)).toMatchObject({
      input: null,
      result: null,
      cancelled: expect.any(String)
    })
    expect(await readMcpAppSnapshot(fallback)).toBeNull()
    const attached = Promise.withResolvers<void>()
    previews.start(
      'recover',
      async () => app,
      () => attached.resolve()
    )
    await attached.promise
    const fresh = { ...app, viewId: 'new', revision: 'new' }
    const delayed = Promise.withResolvers<typeof fresh>()
    const terminal = previews.completing('recover')!
    const recapturing = Promise.withResolvers<void>()
    const recovery = previews.finish('recover', result, undefined, () => {
      recapturing.resolve()
      return delayed.promise
    })
    await recapturing.promise
    expect((await resolveMcpAppCompletion(terminal)).previewState).toBe('unavailable')
    delayed.resolve(fresh)
    expect(await recovery).toEqual(fresh)
    const remapped = Promise.withResolvers<void>()
    previews.start(
      'remapped',
      async () => app,
      () => remapped.resolve()
    )
    await remapped.promise
    expect(
      await previews.finish('remapped', result, undefined, async () => ({
        ...fresh,
        server: 'other'
      }))
    ).toMatchObject({ viewId: app.viewId, previewState: 'unavailable' })
    await writeFile(app.snapshotPath, validPreview)
    await writeFile(saved.snapshotPath, validResult)
    expect(await finishMcpAppSnapshot(app, result)).not.toBeNull()
    await rm(app.documentPath)
    expect(await finishMcpAppSnapshot(app, result)).toBeNull()
  } finally {
    setAgentSessionAttachmentStore(previous, claimer)
    await rm(dir, { recursive: true, force: true })
  }
})

it('admits live previews when stale waiters are blocked behind an active capture', async () => {
  const queue = new McpAppCaptureQueue()
  const pending = Promise.withResolvers<null>()
  const active = queue.preview.schedule(() => pending.promise)
  await Promise.resolve()
  let current = true
  const order: number[] = []
  const waiting = Array.from({ length: 3 }, (_, index) =>
    queue.preview.schedule(
      async () => {
        order.push(index)
        return null
      },
      () => current
    )
  )
  current = false
  const next = queue.preview.schedule(async () => {
    order.push(3)
    return null
  })
  await Promise.all(waiting)
  expect(order).toEqual([])
  pending.resolve(null)
  await Promise.all([active, next])
  expect(order).toEqual([3])
})

it('drains bounded completions while every preview slot is busy', async () => {
  const queue = new McpAppCaptureQueue()
  const pending = Promise.withResolvers<null>()
  const previews = Array.from({ length: 4 }, () => queue.preview.schedule(() => pending.promise))
  try {
    const order: number[] = []
    const requests = Array.from({ length: 5 }, (_, index) =>
      queue.completion.schedule(async () => {
        order.push(index)
        return null
      })
    )
    await Promise.all(requests)
    expect(order).toEqual([0, 1, 2, 3])
  } finally {
    pending.resolve(null)
    await Promise.all(previews)
  }
})

it('reads UTF-16 continuations from UTF-8 byte ranges without tool metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-app-range-'))
  const previous = getAgentSessionAttachmentStore()
  const claimer = getAgentSessionAttachmentClaimer()
  try {
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(dir), {
        hasSession: () => true
      })
    )
    const prefix = 'x'.repeat(131071)
    const suffix = '\u{1f30d}\uFEFF\u6F22'
    const html = prefix + suffix
    const app = await captureMcpAppSnapshot(
      { server: 's', tool: 't', resourceUri: 'ui://demo', input: {}, result: null },
      async () => ({ contents: [{ mimeType: 'text/html;profile=mcp-app', text: html }] })
    )
    if (!app) {
      throw new Error('Missing app')
    }
    await rm(app.snapshotPath)
    indexMcpAppHtml(app.documentPath, html)
    expect(await readMcpAppHtmlRange(app.documentPath, 'v1', 131071)).toEqual({
      ok: true,
      revision: 'v1',
      htmlLength: 131075,
      snapshot: { html: suffix, input: null, result: null }
    })
    expect(await readMcpAppHtmlRange(app.documentPath, 'v1', 131072)).toEqual({
      ok: false,
      reason: 'gone'
    })
  } finally {
    setAgentSessionAttachmentStore(previous, claimer)
    await rm(dir, { recursive: true, force: true })
  }
})
