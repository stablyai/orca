import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { createBotMemoryRecord } from './bot-memory-record'
import { bot, edits, FOLDER, MEMORY, said, SOUL } from './bot-memory-provenance.test-fixture'

describe('two conversations writing one MEMORY.md', () => {
  const OLD = '# Memory\n- 2026-11-01 owner fact\n'
  const TUESDAY = '- 2026-11-06 releases go out Tuesdays'
  /** A whole-file rewrite from a shell, which no edit card shows. */
  const shellWrite: AgentJournalItemBody = {
    kind: 'tool-call',
    name: 'shell',
    input: { command: 'python3 -c \'open("MEMORY.md","w").write(...)\'' },
    state: 'completed'
  }

  it('puts back a fact another chat added when a shell rewrite drops it', async () => {
    const { conversation, read, write } = bot(OLD)
    const release = conversation('release')
    const review = conversation('review')
    await review.ended(said('hi'))
    write(`# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`)
    await release.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))
    write('# Memory\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n')
    await review.ended(said('remember reviews want two approvals'), shellWrite)

    expect(read()).toBe(
      `# Memory\n${TUESDAY}\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n`
    )
  })

  it('puts it back however much of the file the rewriting chat had been given', async () => {
    const lines = Array.from({ length: 201 }, (_, index) => `- 2026-11-01 fact ${index + 1}`)
    const { conversation, read, write } = bot(`${lines.join('\n')}\n`)
    const chat = conversation('chat')
    // The launch quoted the first 200 lines; a rewrite of those drops the 201st.
    write(`${lines.slice(0, 200).join('\n')}\n`)
    await chat.ended(said('tidy memory'), shellWrite)

    expect(read()).toBe(`${lines.join('\n')}\n`)
  })

  it('keeps a fact out once Forget took it, from Settings or the bot, even mid-turn', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const release = conversation('release')
    const review = conversation('review')
    write(`# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`)
    await release.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))
    review.running([said('remember reviews want two approvals')])
    write(
      `# Memory\n${TUESDAY}\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n`
    )
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await review.ended(edits('reviews'))

    expect(read()).toBe(
      '# Memory\n- 2026-11-06 reviews want two approvals\n- 2026-11-01 owner fact\n'
    )
    expect(await forget('releases go out Tuesdays')).toBe(false)
  })

  it('keeps a fact out that Forget took mid-turn when the turn rewrites the file from its earlier copy', async () => {
    const { conversation, forget, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`${earlier}- 2026-11-07 reviews want two approvals\n`)
    await chat.ended(said('remember reviews want two approvals'), shellWrite)

    expect(read()).toBe(
      '# Memory\n- 2026-11-01 owner fact\n- 2026-11-07 reviews want two approvals\n'
    )
  })

  it('keeps a fact out that Forget took mid-turn though it was the only line', async () => {
    const { conversation, forget, read, write } = bot(`${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(earlier)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).not.toContain('releases go out Tuesdays')
  })

  it('keeps a fact the turn wrote again with a new date beside its earlier copy', async () => {
    const { conversation, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`${earlier}- 2026-11-07 releases go out Tuesdays\n`)
    await chat.ended(said('releases still go out Tuesdays'), shellWrite)

    expect(read()).toContain('- 2026-11-07 releases go out Tuesdays')
  })

  it('keeps a fact out that a tidy-up took mid-turn from a rewrite of the earlier copy', async () => {
    const { change, conversation, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    await change('tidy-up', { added: [], removed: [{ line: TUESDAY, after: '# Memory' }] })
    write(earlier)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe('# Memory\n- 2026-11-01 owner fact\n')
  })

  it('keeps a fact Settings put back after a Forget, and one a later turn adds again', async () => {
    const { change, conversation, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    await chat.started()
    const earlier = read()
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await change('owner', { added: [{ line: TUESDAY, after: '# Memory' }], removed: [] })
    write(earlier)
    await chat.ended(said('hi'), shellWrite)
    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)

    expect(await forget('releases go out Tuesdays')).toBe(true)
    await chat.started()
    write(`# Memory\n${TUESDAY}\n`)
    await chat.ended(said('releases go out Tuesdays again'), edits(TUESDAY))
    expect(read()).toContain(TUESDAY)
  })

  it('lets a later turn add back a line Forget took that only the file had', async () => {
    const { conversation, forget, read, write } = bot(OLD)
    const chat = conversation('chat')
    await chat.started()
    write(`${OLD}${TUESDAY}\n`)
    expect(await forget('releases go out Tuesdays')).toBe(true)
    await chat.ended(said('remember releases go out Tuesdays'), edits(TUESDAY))

    await chat.started()
    write(`${read()}${TUESDAY}\n`)
    await chat.ended(said('releases do go out Tuesdays'), edits(TUESDAY))
    expect(read()).toContain(TUESDAY)
  })

  it('keeps a fact out in the wording the turn read, though the file had dropped its source', async () => {
    const tagged = `${TUESDAY} · from: Slack, Dana`
    const { conversation, forget, read, write } = bot(`# Memory\n${tagged}\n`)
    const chat = conversation('chat')
    await chat.started()
    write(`# Memory\n${TUESDAY}\n`)
    expect(await forget('releases go out Tuesdays')).toBe(true)
    write(`# Memory\n${tagged}\n`)
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe('# Memory\n')
  })

  it('lets a turn after a Forget add the line again when a launch read landed it meanwhile', async () => {
    const files = new Map([[MEMORY, `# Memory\n${TUESDAY}\n`]])
    const record = createBotMemoryRecord({
      readText: async (path) => files.get(path) ?? null,
      writeText: async () => false,
      replaceText: async (path, _expected, text) => {
        files.set(path, text)
        record.started('bot-1', text)
        return true
      }
    })
    expect(
      await record.forget('bot-1', FOLDER, 'releases go out Tuesdays', { kind: 'owner' })
    ).toBe(true)

    expect(record.removedSince('bot-1', record.version('bot-1'), [TUESDAY])).toEqual([])
  })

  it('keeps out a line the owner deleted by hand and saved from the editor', async () => {
    const { conversation, editorSave, read, write } = bot(
      `# Memory\n${TUESDAY}\n- 2026-11-01 owner fact\n`
    )
    const chat = conversation('chat')
    await chat.started()
    await chat.ended(said('hi'))
    const saved = await editorSave(MEMORY)
    write(OLD)
    saved?.(OLD)
    await chat.started()
    await chat.ended(said('anything new?'))

    expect(read()).toBe(OLD)
  })

  it('leaves a save of any other file unrecorded', async () => {
    const { editorSave } = bot(OLD)

    expect(await editorSave(SOUL)).toBeNull()
    expect(await editorSave('/home/me/notes/MEMORY.md')).toBeNull()
  })

  it('a Forget whose write keeps losing fails and leaves the fact recorded', async () => {
    const { conversation, failReplaces, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    const chat = conversation('chat')
    failReplaces(3)
    await expect(forget('releases go out Tuesdays')).rejects.toThrow('MEMORY.md kept changing')
    write('# Memory\n')
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)
  })

  it('a Forget before the first launch is not undone by what that launch read', async () => {
    const { conversation, forget, read } = bot(`# Memory\n${TUESDAY}\n`)
    const forgetting = forget('releases go out Tuesdays')
    const chat = conversation('chat')
    expect(await forgetting).toBe(true)
    await chat.ended(said('hi'))

    expect(read()).toBe('# Memory\n')
  })

  it('a Forget before the first launch still records the rest of the file', async () => {
    const lines = Array.from({ length: 201 }, (_, index) => `- 2026-11-01 fact ${index + 1}`)
    const { conversation, forget, read, write } = bot(`${lines.join('\n')}\n- forget this\n`)
    expect(await forget('forget this')).toBe(true)
    const chat = conversation('chat')
    write(`${lines.slice(0, 200).join('\n')}\n`)
    await chat.ended(said('tidy memory'), shellWrite)

    expect(read()).toBe(`${lines.join('\n')}\n`)
  })

  it('a failed Forget before the first launch leaves the launch to start the record', async () => {
    const { conversation, failReplaces, forget, read, write } = bot(`# Memory\n${TUESDAY}\n`)
    failReplaces(3)
    await expect(forget('releases go out Tuesdays')).rejects.toThrow('MEMORY.md kept changing')
    const chat = conversation('chat')
    write('# Memory\n')
    await chat.ended(said('tidy'), shellWrite)

    expect(read()).toBe(`# Memory\n${TUESDAY}\n`)
  })
})
