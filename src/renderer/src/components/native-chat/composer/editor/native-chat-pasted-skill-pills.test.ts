// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { useAppStore } from '@/store'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import {
  getAgentSlashCommands,
  type NativeChatSessionSkill,
  type SlashCommandSuggestion
} from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import type { SkillDiscoveryTarget } from '../../../../../../shared/skills/discovery/skills'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatPickerState } from '../pickers/use-native-chat-picker-state'
import { useNativeChatSkills } from '../pickers/use-native-chat-skills'
import {
  insertNativeChatPastedText,
  type NativeChatComposerInput
} from './native-chat-composer-input'
import { promptSkillRefs, promptText, promptTextOffset } from './native-chat-prompt-document'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { insertNativeChatPromptSuggestion } from './native-chat-prompt-suggestion-accept'
import { useNativeChatPasteText } from './use-native-chat-paste-text'

const discover = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: discover }))

const SCOPE = 'pasted-skills'
const LOCAL = { kind: 'local' } as const
const HOME = '/home/me/.agents/skills'
let editor: Editor

function scanOf(root: string, ...names: string[]) {
  return {
    scannedAt: 0,
    sources: [{ id: root, path: root, owner: null, sourceKind: 'home', exists: true }],
    skills: names.map((name) => ({
      id: name,
      name,
      description: name,
      providers: ['agent-skills'],
      sourceKind: 'home',
      rootPath: root,
      directoryPath: `${root}/${name}`,
      skillFilePath: `${root}/${name}/SKILL.md`,
      installed: true
    }))
  }
}

const scan = (...names: string[]) => scanOf(HOME, ...names)

type PromptOptions = {
  initial?: string
  agentCommands?: readonly SlashCommandSuggestion[]
  sessionSkills?: readonly NativeChatSessionSkill[]
  launchHost?: RuntimeClientTarget
  /** The chat of this tab, in place of a launch panel. */
  tabId?: string
}

/** The chat's real picker over its real editor schema, on an agent that scans its skills. */
function mountPrompt(
  agent: AgentType,
  {
    initial = '',
    agentCommands = getAgentSlashCommands(agent),
    sessionSkills,
    tabId = '',
    launchHost = tabId ? undefined : LOCAL
  }: PromptOptions = {}
) {
  editor = new Editor({
    extensions: nativeChatPromptExtensions(),
    content: promptTextContent(initial)
  })
  editor.commands.focus('end')
  const input = createNativeChatPromptInput({
    editor,
    scopeKey: SCOPE,
    adopted: { current: undefined },
    applyPosition: () => {},
    textPositions: {} as Parameters<typeof createNativeChatPromptInput>[0]['textPositions'],
    pasteText: (text) => hook.result.current.paste(text)
  })
  const textareaRef = { current: input as NativeChatComposerInput }
  const isComposing = vi.fn(() => false)
  const hook = renderHook(
    ({ scope }) => {
      const [draft, setDraft] = useState(initial)
      const [caret, setCaret] = useState(initial.length)
      const picker = useNativeChatPickerState({
        agent,
        terminalTabId: tabId,
        launchHost,
        draftScopeKey: scope,
        draft,
        caret,
        agentCommands,
        sessionSkills,
        recalledFromHistory: false,
        disabled: false,
        isComposing,
        textareaRef,
        setDraft,
        setCaret,
        setActiveSuggestion: () => {}
      })
      const paste = useNativeChatPasteText(editor, scope, picker.pastedSkills)
      return { picker, paste, setDraft, setCaret }
    },
    { initialProps: { scope: SCOPE } }
  )
  editor.on('update', () => {
    const text = promptText(editor.state.doc)
    updateNativeChatComposerDraft(SCOPE, { text, document: editor.getJSON() }, 'immediate')
    hook.result.current.setDraft(text)
    hook.result.current.setCaret(promptTextOffset(editor.state.doc, editor.state.selection.from))
  })
  return {
    ...hook,
    input,
    isComposing,
    paste: (text: string) => act(async () => void insertNativeChatPastedText(input, text)),
    type: (text: string) => act(async () => void editor.commands.insertContent(text)),
    classify: () => hook.result.current.picker.classifySend(promptText(editor.state.doc))
  }
}

/** The prompt as shown: a pill as `[name]`. */
function shown(): string {
  return editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', (node) =>
    node.type.name === 'nativeChatSkill' ? `[${node.attrs.token}]` : `<${node.type.name}>`
  )
}

beforeEach(() => {
  discover.mockReset()
  discover.mockImplementation(async () => scan('s1', 's2', 'sharpen', 'clear'))
})
afterEach(() => {
  cleanup()
  editor.destroy()
  clearNativeChatComposerDraftsForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

/** Opens and closes the menu, after which the chat has read its skills. */
async function readSkills(prompt: ReturnType<typeof mountPrompt>): Promise<void> {
  await prompt.type('/')
  await act(async () => void editor.commands.clearContent(true))
}

it('sends the file a pill hides, which runs a hidden skill anywhere in a message', async () => {
  const prompt = mountPrompt('openclaude')
  await readSkills(prompt)
  const text = '修一下 /s1 (~/.agents/skills/s1/SKILL.md) /nope (~/x/nope/SKILL.md) /s2 fix'
  act(() => void insertNativeChatPastedText(prompt.input, text))
  // Before any await: the list was read, so the pills are in the paste itself.
  expect(shown()).toBe('修一下 [/s1] /nope (~/x/nope/SKILL.md) [/s2] fix')
  expect(readNativeChatComposerDraft(SCOPE).text).toBe(text)
  await act(async () => void editor.commands.undo())
  expect(shown()).toBe('')
})

it('keeps commands and code as typed, and a pasted skill clear of the text around it', async () => {
  const prompt = mountPrompt('openclaude')
  await readSkills(prompt)
  await prompt.paste('/clear /Users/foo/bar.ts')
  expect(shown()).toBe('/clear /Users/foo/bar.ts')
  await act(
    async () =>
      void editor.commands.setContent(promptTextContent('```\n\n```'), { emitUpdate: true })
  )
  await act(async () => void editor.commands.setTextSelection(6))
  await prompt.paste('/s1 ')
  expect(shown()).toBe('```\n/s1 \n```')
  await act(
    async () => void editor.commands.setContent(promptTextContent('看图fix'), { emitUpdate: true })
  )
  await act(async () => void editor.commands.setTextSelection(3))
  await prompt.paste('/s1')
  await prompt.type('x')
  expect(shown()).toBe('看图 [/s1] xfix')
})

it('turns a cold paste into pills, never under an IME or over what was typed since', async () => {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('openclaude')
  await prompt.paste('/s1 /s2 /sharpen')
  await prompt.type('-more')
  await act(async () => void editor.commands.insertContentAt(7, 'x'))
  prompt.isComposing.mockReturnValue(true)
  await act(async () => list.resolve(scan('s1', 's2', 'sharpen')))
  expect(shown()).toBe('/s1 /sx2 /sharpen-more')
  prompt.isComposing.mockReturnValue(false)
  await prompt.type('!')
  expect(shown()).toBe('[/s1] /sx!2 /sharpen-more')
})

it('gives up a cold paste once the box shows another chat', async () => {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('openclaude')
  await prompt.paste('/s1 ')
  prompt.rerender({ scope: 'another-chat' })
  await act(async () => list.resolve(scan('s1')))
  expect(shown()).toBe('/s1 ')
})

it('sends a leading pasted skill as a message, not as an unknown command', async () => {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('codex')
  await prompt.paste('$s1')
  expect(prompt.classify()).toBe('unknown-token')
  await act(async () => list.resolve(scan('s1')))
  expect(shown()).toBe('[$s1] ')
  expect(prompt.classify()).toBe('chat')
  // The pill came later, yet goes with the paste that named it.
  await act(async () => void editor.commands.undo())
  expect(shown()).toBe('')
})

/** A cold paste over the selected first word of `test then`. */
async function pasteColdOverWord() {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('openclaude', { initial: 'test then' })
  await act(async () => void editor.commands.setTextSelection({ from: 1, to: 5 }))
  await prompt.paste('/s1')
  return { prompt, load: () => act(async () => list.resolve(scan('s1'))) }
}

it('gives back what a cold paste replaced once its pill is undone', async () => {
  const { load } = await pasteColdOverWord()
  await load()
  expect(shown()).toBe('[/s1] then')
  // Past the space that was there, as after a pick.
  expect(editor.state.selection.head).toBe(3)
  await act(async () => void editor.commands.undo())
  expect(shown()).toBe('test then')
  expect([editor.state.selection.from, editor.state.selection.to]).toEqual([1, 5])
  await act(async () => void editor.commands.redo())
  expect(shown()).toBe('[/s1] then')
})

it('undoes a space typed while the skills load on its own', async () => {
  const { load } = await pasteColdOverWord()
  await act(async () => editor.view.dispatch(editor.state.tr.insertText(' ')))
  await load()
  expect(shown()).toBe('[/s1]  then')
  await act(async () => void editor.commands.undo())
  expect(shown()).toBe('[/s1] then')
  await act(async () => void editor.commands.undo())
  expect(shown()).toBe('test then')
})

it('makes a pill only of the file the agent will load', async () => {
  const review = (path: string) => ({ name: 'review', path })
  const prompt = mountPrompt('codex', { sessionSkills: [review('/active/review/SKILL.md')] })
  const text = '$review (/old/review/SKILL.md) $review (/active/review/SKILL.md) '
  await prompt.paste(text)
  expect(shown()).toBe('$review (/old/review/SKILL.md) [$review] ')
  expect(promptText(editor.state.doc)).toBe(text)
  expect(promptSkillRefs(editor.getJSON())).toEqual([review('/active/review/SKILL.md')])
  cleanup()
  editor.destroy()

  const twice = mountPrompt('codex', {
    sessionSkills: [review('/a/review/SKILL.md'), review('/b/review/SKILL.md')]
  })
  await twice.paste('$review $review (/b/review/SKILL.md) $review (/c/review/SKILL.md) ')
  expect(shown()).toBe('$review [$review] $review (/c/review/SKILL.md) ')
  expect(promptSkillRefs(editor.getJSON())).toEqual([review('/b/review/SKILL.md')])
})

it('knows a skill by every folder that links to it, and by no other', async () => {
  const listed = scan('s1')
  Object.assign(listed.skills[0], { rootPaths: [HOME, '/home/me/.claude/skills'] })
  discover.mockResolvedValue(listed)
  const prompt = mountPrompt('openclaude')
  await prompt.paste('/s1 (~/.claude/skills/s1/SKILL.md) /s1 (~/old/s1/SKILL.md) ')
  expect(shown()).toBe('[/s1] /s1 (~/old/s1/SKILL.md) ')
})

it.each([LOCAL, { kind: 'environment', environmentId: 'remote' } as const])(
  'lists no project’s skills before a workspace is chosen, on $kind',
  async (launchHost) => {
    discover.mockImplementation(
      async (_target: unknown, _method: string, { sourceKinds }: SkillDiscoveryTarget) => {
        const result = scan('s1', 'only-in-other-repo')
        result.skills[1].sourceKind = 'repo'
        return {
          ...result,
          skills: result.skills.filter(
            ({ sourceKind }) => !sourceKinds || sourceKinds.some((kind) => kind === sourceKind)
          )
        }
      }
    )
    const prompt = mountPrompt('openclaude', { launchHost })
    await prompt.paste('/only-in-other-repo /s1 ')
    expect(shown()).toBe('/only-in-other-repo [/s1] ')
  }
)

it('leaves skills named in inline code alone, pasted whole or into it, listed or not yet', async () => {
  const code = 'Try `echo /s1 now` or ``a ` /s1 b`` then /s2 '
  const prompt = mountPrompt('openclaude')
  await prompt.paste(code)
  expect(shown()).toBe('Try `echo /s1 now` or ``a ` /s1 b`` then [/s2] ')
  // Now listed: into a closed span, then into one still being typed.
  await act(
    async () =>
      void editor.commands.setContent(promptTextContent('`echo  now`'), { emitUpdate: true })
  )
  await act(async () => void editor.commands.setTextSelection(7))
  await prompt.paste('/s1')
  expect(shown()).toBe('`echo /s1 now`')
  await act(
    async () => void editor.commands.setContent(promptTextContent('`echo '), { emitUpdate: true })
  )
  await act(async () => void editor.commands.setTextSelection(7))
  await prompt.paste('/s1')
  expect(shown()).toBe('`echo /s1')
})

it('leaves a cold paste alone once inline code is typed around it', async () => {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('openclaude')
  await prompt.paste('run /s1 now /s2 ')
  await act(async () => void editor.commands.insertContentAt(12, '`'))
  await act(async () => void editor.commands.insertContentAt(1, '`'))
  await act(async () => list.resolve(scan('s1', 's2')))
  expect(shown()).toBe('`run /s1 now` [/s2] ')
})

it('keeps a bot’s mention whole whatever skill its name spells', async () => {
  const mention = (skill: string) => `[Bot: Team /${skill} morning](bot:bot1)`
  const text = `${mention('s1')} ${mention('nope')} /s2 `
  const prompt = mountPrompt('openclaude')
  const expected = '<nativeChatBotMention> <nativeChatBotMention> [/s2] '
  await prompt.paste(text)
  expect(shown()).toBe(expected)
  await act(async () => void editor.commands.clearContent(true))
  await prompt.paste(text)
  expect(shown()).toBe(expected)
  expect(promptText(editor.state.doc)).toBe(text)
})

it('takes a skill reported as a command for a skill, however it gets into the prompt', async () => {
  discover.mockImplementation(async () => scan('rubric', 'init'))
  const prompt = mountPrompt('opencode', {
    agentCommands: [
      { name: 'rubric', description: 'rubric' },
      { name: 'init', description: 'Writes AGENTS.md' }
    ]
  })
  const clear = () => act(async () => void editor.commands.clearContent(true))
  // Before the first scan, then from the closed menu's last one.
  for (const _ of ['cold', 'read']) {
    await prompt.paste('/rubric fix /init ')
    expect(shown()).toBe('[/rubric] fix /init ')
    expect(prompt.classify()).toBe('chat')
    await clear()
  }
  await prompt.type('/rubric')
  const menu = prompt.result.current.picker.autocomplete
  const picked =
    menu.mode === 'slash' ? menu.items.find(({ name }) => name === 'rubric') : undefined
  await act(async () => prompt.result.current.picker.completeItem(picked!))
  expect(shown()).toBe('[/rubric] ')
  expect(prompt.classify()).toBe('chat')
})

it('takes an accepted suggestion as it was shown', async () => {
  const prompt = mountPrompt('pi')
  await prompt.paste('/s1 ')
  expect(shown()).toBe('[/skill:s1] ')
  await act(async () => void editor.commands.clearContent(true))
  await act(async () => void insertNativeChatPromptSuggestion('/s1 then /skill:s2 ', prompt.input))
  expect(shown()).toBe('/s1 then /skill:s2 ')
})

/** A Pi prompt with its leading `/s1` selected, and the skill list on its way. */
async function selectWhileCold(initial: string) {
  const list = Promise.withResolvers<ReturnType<typeof scan>>()
  discover.mockReturnValue(list.promise)
  const prompt = mountPrompt('pi', { initial })
  await act(async () => void editor.commands.setTextSelection({ from: 1, to: 4 }))
  return { prompt, load: () => act(async () => list.resolve(scan('s1', 's2', 'sharpen'))) }
}

it('leaves the text an undone cold paste gave back, even the very same', async () => {
  const { prompt, load } = await selectWhileCold('/s1 then')
  await prompt.paste('/s1')
  await act(async () => void editor.commands.undo())
  const changed = vi.fn()
  editor.on('transaction', changed)
  await load()
  expect(shown()).toBe('/s1 then')
  expect(promptText(editor.state.doc)).toBe('/s1 then')
  expect([editor.state.selection.from, editor.state.selection.to]).toEqual([1, 4])
  expect(changed).not.toHaveBeenCalled()
})

it('gives up only the cold token an edit reached into, though it reads the same again', async () => {
  const { prompt, load } = await selectWhileCold('')
  await prompt.paste('/s1 /s2 /sharpen ')
  // One is partly replaced by the same text, the other split and joined again.
  await act(async () => {
    editor.view.dispatch(editor.state.tr.insertText('1', 3, 4))
    editor.view.dispatch(editor.state.tr.insertText('x', 7).delete(7, 8))
  })
  await load()
  expect(shown()).toBe('/s1 /s2 [/skill:sharpen] ')
})

it('reads a path under ~ only in the home the scan names', async () => {
  const review = (home: string) => ({
    name: 'review',
    path: `${home}/.agents/skills/review/SKILL.md`
  })
  const text = '$review (~/.agents/skills/review/SKILL.md) '
  for (const { home, pill } of [
    { home: '/home/other', pill: false },
    { home: '/home/test', pill: true }
  ]) {
    const list = Promise.withResolvers<ReturnType<typeof scan>>()
    discover.mockReturnValue(list.promise)
    const prompt = mountPrompt('codex', { sessionSkills: [review(home)] })
    await prompt.paste(text)
    expect(shown()).toBe(text)
    // No skill is in that home; the scan still names it.
    await act(async () => list.resolve(scanOf('/home/test/.agents/skills')))
    const expected = pill ? [review(home)] : []
    expect(shown()).toBe(pill ? '[$review] ' : text)
    expect(promptSkillRefs(editor.getJSON())).toEqual(expected)
    await act(async () => void editor.commands.clearContent(true))
    await prompt.paste(text)
    expect(shown()).toBe(pill ? '[$review] ' : text)
    expect(promptSkillRefs(editor.getJSON())).toEqual(expected)
    cleanup()
    editor.destroy()
  }
})

it('leaves a skill in inline code alone where the code runs on over a line like `2. `', async () => {
  const text = 'Try `1. inspect\n2. $review now` then continue.'
  discover.mockImplementation(async () => scan('review'))
  const prompt = mountPrompt('codex')
  for (const _ of ['cold', 'read']) {
    await prompt.paste(text)
    expect(shown()).toBe(text)
    expect(promptSkillRefs(editor.getJSON())).toEqual([])
    await act(async () => void editor.commands.clearContent(true))
  }
  await prompt.paste('- item 1 `open\n- item 2 $review ')
  expect(shown()).toBe('- item 1 `open\n- item 2 [$review] ')
})

it.each(['opencode', 'antigravity'] as const)(
  'reads the skills for a paste made before the folder of a %s chat is known',
  async (agent) => {
    discover.mockImplementation(async () => scan('rubric'))
    const tab = {
      id: 'floating-chat',
      entityId: 'session-1',
      contentType: 'agent-session',
      agentSessionAgent: agent
    }
    useAppStore.setState({
      unifiedTabsByWorktree: { [FLOATING_TERMINAL_WORKTREE_ID]: [tab as never] }
    })
    const discovery = renderHook(() => useNativeChatSkills(agent, tab.id))
    expect(discovery.result.current.lastRead()).toBeUndefined()
    const prompt = mountPrompt(agent, {
      tabId: tab.id,
      agentCommands: [{ name: 'rubric', description: 'rubric' }]
    })
    await prompt.paste('/rubric fix ')
    // The menu is closed: the paste alone has to ask.
    expect(prompt.result.current.picker.autocomplete.mode).toBe('none')
    expect(discover).not.toHaveBeenCalled()
    expect(shown()).toBe('/rubric fix ')
    await act(async () =>
      useAppStore.setState({
        structuredSessionLaunchDirectoryByTabId: {
          [tab.id]: { sessionId: tab.entityId, launchDirectory: '/work' }
        }
      })
    )
    expect(discover).toHaveBeenCalledTimes(1)
    expect(shown()).toBe('[/rubric] fix ')
    expect(prompt.classify()).toBe('chat')
  }
)

it.each([
  ['codex', 'Read $review guide'],
  ['pi', 'Read /review guide']
] as const)(
  'links selected text in %s as written, whatever skill it names',
  async (agent, text) => {
    discover.mockImplementation(async () => scan('review'))
    const prompt = mountPrompt(agent)
    await readSkills(prompt)
    await prompt.type(text)
    await act(async () => void editor.commands.selectAll())
    const { from, to } = editor.state.selection
    await prompt.paste('https://example.com/docs')
    expect(shown()).toBe(`[${text}](https://example.com/docs)`)
    expect(promptText(editor.state.doc)).toBe(`[${text}](https://example.com/docs)`)
    expect(promptSkillRefs(editor.getJSON())).toEqual([])
    await act(async () => void editor.commands.undo())
    expect(shown()).toBe(text)
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([from, to])
  }
)

it('checks a written path followed by sentence punctuation and protects multiline code inside list items', async () => {
  const activePath = `${HOME}/review/SKILL.md`
  const prompt = mountPrompt('codex', {
    sessionSkills: [{ name: 'review', path: activePath }]
  })

  await prompt.paste('Please use $review (/old/review/SKILL.md).')
  expect(shown()).toBe('Please use $review (/old/review/SKILL.md).')
  expect(promptSkillRefs(editor.getJSON())).toEqual([])

  await act(async () => void editor.commands.clearContent())
  await prompt.paste(`Please use $review (${activePath}).`)
  expect(shown()).toBe('Please use [$review].')
  expect(promptText(editor.state.doc)).toBe(`Please use $review (${activePath}).`)
  expect(promptSkillRefs(editor.getJSON())).toEqual([{ name: 'review', path: activePath }])

  await act(async () => void editor.commands.clearContent())
  const listCode = '- Try `1. inspect\n  2. $review now` then continue.'
  await prompt.paste(listCode)
  expect(shown()).toBe(listCode)
  expect(promptSkillRefs(editor.getJSON())).toEqual([])

  cleanup()
  editor.destroy()
  discover.mockImplementation(async () => scan('review'))
  const piPrompt = mountPrompt('pi')
  await readSkills(piPrompt)
  const piListCode = '- Try `1. inspect\n  2. /review now` then continue.'
  await piPrompt.paste(piListCode)
  expect(shown()).toBe(piListCode)
  expect(promptText(editor.state.doc)).toBe(piListCode)
})
