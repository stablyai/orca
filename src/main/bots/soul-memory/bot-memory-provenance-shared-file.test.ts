import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { bot, edits, MEMORY, said } from './bot-memory-provenance.test-fixture'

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
})
