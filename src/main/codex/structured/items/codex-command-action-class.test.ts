import { describe, expect, it } from 'vitest'
import { commandActionFacts } from './codex-command-action-class'
import { codexJournalItem } from './codex-structured-item-translation'

describe('commandActionFacts', () => {
  it('classifies homogeneous read, search, and listFiles actions with their target fields', () => {
    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-read',
        commandActions: [{ type: 'read', command: 'cat package.json', path: 'package.json' }]
      })
    ).toEqual({ name: 'read', fields: { path: 'package.json' } })

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-search',
        commandActions: [{ type: 'search', command: 'rg TODO src', query: 'TODO', path: 'src' }]
      })
    ).toEqual({ name: 'search', fields: { query: 'TODO', directory: 'src' } })

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-list',
        commandActions: [{ type: 'listFiles', command: 'ls src', path: 'src' }]
      })
    ).toEqual({ name: 'list', fields: { directory: 'src' } })
  })

  it('keeps only agreed target fields across repeated actions of the same class', () => {
    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-multi-read',
        commandActions: [
          { type: 'read', command: 'cat a.ts', path: 'a.ts' },
          { type: 'read', command: 'cat b.ts', path: 'b.ts' }
        ]
      })
    ).toEqual({ name: 'read', fields: {} })

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-same-dir-search',
        commandActions: [
          { type: 'search', command: 'rg foo src', query: 'foo', path: 'src' },
          { type: 'search', command: 'rg bar src', query: 'bar', path: 'src' }
        ]
      })
    ).toEqual({ name: 'search', fields: { directory: 'src' } })
  })

  it('returns null when classified actions are mixed with unknown or unrecognized actions', () => {
    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-read-then-unknown',
        command: 'cat package.json && npm test',
        commandActions: [
          { type: 'read', command: 'cat package.json', path: 'package.json' },
          { type: 'unknown', command: 'npm test' }
        ]
      })
    ).toBeNull()

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-unknown-then-read',
        command: 'rm -rf dist && cat package.json',
        commandActions: [
          { type: 'unknown', command: 'rm -rf dist' },
          { type: 'read', command: 'cat package.json', path: 'package.json' }
        ]
      })
    ).toBeNull()

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-search-and-malformed',
        commandActions: [{ type: 'search', query: 'TODO', path: 'src' }, null]
      })
    ).toBeNull()
  })

  it('returns null for mixed known classes, empty arrays, and prototype-key types', () => {
    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-mixed-known',
        commandActions: [
          { type: 'read', path: 'package.json' },
          { type: 'search', query: 'vitest', path: 'src' }
        ]
      })
    ).toBeNull()

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-empty',
        commandActions: []
      })
    ).toBeNull()

    expect(
      commandActionFacts({
        type: 'commandExecution',
        id: 'cmd-proto',
        commandActions: [{ type: '__proto__', path: 'package.json' }]
      })
    ).toBeNull()
  })

  it('keeps compound commands with unknown actions as shell tool calls in codexJournalItem', () => {
    const translated = codexJournalItem({
      type: 'commandExecution',
      id: 'cmd-compound',
      status: 'completed',
      command: 'cat package.json && npm test',
      cwd: '/repo',
      commandActions: [
        { type: 'read', command: 'cat package.json', path: 'package.json' },
        { type: 'unknown', command: 'npm test' }
      ]
    })

    expect(translated.handled).toBe(true)
    expect(translated.body).toMatchObject({
      kind: 'tool-call',
      name: 'shell',
      callId: 'cmd-compound'
    })
    if (translated.body?.kind !== 'tool-call') {
      throw new Error('expected tool-call journal body')
    }
    expect(translated.body.input).toEqual({
      command: 'cat package.json && npm test',
      cwd: '/repo'
    })
  })
})
