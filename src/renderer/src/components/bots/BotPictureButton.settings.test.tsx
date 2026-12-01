// @vitest-environment happy-dom

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import type * as BotAvatarIntakeModule from './bot-avatar-intake'
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarGenerationCapability,
  type AvatarGenerationResult
} from '../../../../shared/avatar-generation/avatar-generation-contract'

type TestState = {
  savedPng: string | null
  botAvatar: string | null
  revision: number
  errorToasts: string[]
  setBots: Set<(next: Bot) => void>
}

function makeBot(avatar: string | null, avatarRevision: number): Bot {
  return {
    id: 'bot-1',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'fw-scout',
    agent: 'claude',
    avatar,
    avatarRevision,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
}

const state = vi.hoisted((): TestState => ({
  savedPng: null,
  botAvatar: 'mascot:D1',
  revision: 1,
  errorToasts: [],
  setBots: new Set()
}))

vi.mock('@/lib/bot-catalog', () => ({
  readBotAvatarPng: async () => state.savedPng,
  readBotGenerationRevision: async (_ref: unknown, revision: number, epoch?: string) => ({
    revision,
    epoch
  }),
  readHostBots: () => [makeBot(state.botAvatar, state.revision)],
  uploadBotAvatar: async (_ref: unknown, png: string) => {
    state.savedPng = png
    state.revision += 1
    state.botAvatar = `upload:rev-${state.revision}`
    const next = makeBot(state.botAvatar, state.revision)
    for (const setBot of state.setBots) {
      setBot(next)
    }
    return next
  }
}))

vi.mock('@/lib/bot-host-status', () => ({
  botHostHas: () => true,
  useBotHostHas: () => true
}))

vi.mock('sonner', () => ({
  toast: {
    error: (msg: string) => {
      state.errorToasts.push(String(msg))
    },
    success: () => {}
  }
}))

vi.mock('./bot-avatar-intake', async (importOriginal) => {
  const actual = await importOriginal<typeof BotAvatarIntakeModule>()
  return {
    ...actual,
    avatarPngFromBlob: async (blob: Blob) => {
      const text = await blob.text()
      if (text === 'BAD_IMAGE') {
        throw new actual.BotAvatarIntakeFailure('type')
      }
      return text || 'GENERATED_PNG'
    }
  }
})

vi.mock('./bot-update-reporting', () => ({
  updateBotReporting: async (_bot: Bot, updates: Record<string, unknown>) => {
    if (typeof updates.avatar === 'string') {
      state.botAvatar = updates.avatar
    }
    return null
  }
}))

vi.mock('./use-bot-slack-icons', () => ({
  withSlackIconPublish: <T,>(fn: T): T => fn
}))

import { useBotPictureSetting } from '../settings/bots/use-bot-picture-setting'
import { BotPictureButton } from './BotPictureButton'
import { useBotPicturePaste } from './settings-view/use-bot-picture-paste'
import { resetAvatarRequestsForTests } from './avatar-generation-requests'
import { refreshAvatarCapability } from './avatar-generation-capability-store'

function MountedSettings({ testId = 'settings-root' }: { testId?: string }): React.JSX.Element {
  const [bot, setBot] = useState<Bot>(() => makeBot(state.botAvatar, state.revision))
  state.setBots.add(setBot)
  const picture = useBotPictureSetting(bot, async () => bot)
  const onPaste = useBotPicturePaste(bot)
  return (
    <TooltipProvider>
      <div data-testid={testId} onPaste={onPaste}>
        <BotPictureButton bot={bot} picture={picture} avatarClassName="size-12" />
      </div>
    </TooltipProvider>
  )
}

function pasteImageOn(target: HTMLElement, content: string): void {
  const file = new File([content], 'img.png', { type: 'image/png' })
  const item = { kind: 'file', type: 'image/png', getAsFile: () => file }
  const clipboardData = { items: [item], files: [file] }
  fireEvent.paste(target, { clipboardData })
}

async function openPicker(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot picture' }))
  await screen.findByRole('button', { name: 'Generate' })
}

async function closePicker(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Edit bot picture' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Generate' })).toBeNull())
}

async function startGeneration(prompt = 'a fox'): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Generate' }))
  const input = await screen.findByRole('textbox', { name: 'Picture description' })
  fireEvent.change(input, { target: { value: prompt } })
  fireEvent.click(screen.getByRole('button', { name: 'Generate picture' }))
}

describe('mounted Settings picture ownership and Use contract', () => {
  beforeEach(() => {
    state.savedPng = null
    state.botAvatar = 'mascot:D1'
    state.revision = 1
    state.errorToasts = []
    state.setBots = new Set()
  })

  afterEach(() => {
    cleanup()
    resetAvatarRequestsForTests()
    vi.unstubAllGlobals()
  })

  it('cancels a running generation on newer Settings paste, leaves Generate mode, and suppresses late results/errors', async () => {
    const run = deferred<AvatarGenerationResult>()
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () => run.promise,
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')
    await screen.findByRole('button', { name: 'Stop' })

    // Newer valid paste in Settings supersedes the running generation and leaves Generate mode.
    pasteImageOn(screen.getByTestId('settings-root'), 'PASTED_PNG')
    await waitFor(() => expect(state.savedPng).toBe('PASTED_PNG'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull())
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()

    // Late generation failure must not surface an error, toast, or overwrite the saved image.
    run.resolve({ ok: false, error: 'timed-out', agent: 'codex' })
    await flushMicrotasks()
    expect(state.errorToasts).toEqual([])
    expect(state.savedPng).toBe('PASTED_PNG')

    // Reopening Generate shows an idle editable field (no obsolete running state or Stop).
    fireEvent.click(await screen.findByRole('button', { name: 'Generate' }))
    const reopenedInput = await screen.findByRole('textbox', { name: 'Picture description' })
    expect(reopenedInput.hasAttribute('readonly')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()

    // Closing and reopening shows the pasted image, never forcing Generate open.
    await closePicker()
    await openPicker()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
    expect(state.savedPng).toBe('PASTED_PNG')
  })

  it('keeps a newer picture from a second mounted Settings owner when an older held generation lands', async () => {
    // Its own revision, so the shared picture cache can't answer with an earlier test's upload.
    state.revision = 70
    const held = deferred<AvatarGenerationResult>()
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () => held.promise,
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(
      <>
        <MountedSettings testId="owner-one" />
        <MountedSettings testId="owner-two" />
      </>
    )
    const ownerOneEdit = within(screen.getByTestId('owner-one')).getByRole('button', {
      name: 'Edit bot picture'
    })
    fireEvent.click(ownerOneEdit)
    await startGeneration('a fox')
    await screen.findByRole('button', { name: 'Stop' })

    // The second owner accepts picture B while A is still held by the agent.
    pasteImageOn(screen.getByTestId('owner-two'), 'PICTURE_B')
    await waitFor(() => expect(state.savedPng).toBe('PICTURE_B'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull())

    // A succeeds after B was accepted: it never becomes a preview Use could save.
    held.resolve({
      ok: true,
      agent: 'codex',
      image: { mimeType: 'image/png', base64: btoa('GENERATED_A') }
    })
    await flushMicrotasks()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(document.querySelector('img[src="data:image/png;base64,GENERATED_A"]')).toBeNull()
    expect(state.savedPng).toBe('PICTURE_B')
    expect(state.botAvatar).toBe('upload:rev-71')

    // Reopening the first owner, then remounting Settings, reads B back from the host; A is gone.
    fireEvent.click(ownerOneEdit)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(ownerOneEdit)
    const reopened = await screen.findByRole('dialog')
    await waitFor(() =>
      expect(reopened.querySelector('img[src="data:image/png;base64,PICTURE_B"]')).not.toBeNull()
    )
    expect(within(reopened).queryByRole('button', { name: 'Use' })).toBeNull()
    cleanup()
    state.setBots = new Set()
    render(<MountedSettings testId="owner-one" />)
    await openPicker()
    const remounted = screen.getByRole('dialog')
    await waitFor(() =>
      expect(remounted.querySelector('img[src="data:image/png;base64,PICTURE_B"]')).not.toBeNull()
    )
    expect(within(remounted).queryByRole('button', { name: 'Use' })).toBeNull()
    expect(document.querySelector('img[src="data:image/png;base64,GENERATED_A"]')).toBeNull()
  })

  it('cancels a running generation and discards a waiting preview when the popover closes, never writing in the background', async () => {
    const run = deferred<AvatarGenerationResult>()
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () => run.promise,
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')
    await screen.findByRole('button', { name: 'Stop' })

    await closePicker()
    run.resolve({
      ok: true,
      agent: 'codex',
      image: { mimeType: 'image/png', base64: btoa('LATE_GEN') }
    })
    await flushMicrotasks()

    // Nothing generated is applied in the background; reopening starts clean on the saved picture.
    expect(state.savedPng).toBeNull()
    expect(state.errorToasts).toEqual([])
    await openPicker()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
  })

  it('drops a waiting generated preview after a newer Settings paste so reopening cannot Use the older image', async () => {
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: async (): Promise<AvatarGenerationResult> => ({
          ok: true,
          agent: 'codex',
          image: { mimeType: 'image/png', base64: btoa('OLDER_GENERATED') }
        }),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')

    // Preview waits for Use (not saved yet) and is announced in the polite completion status.
    await screen.findByRole('button', { name: 'Use' })
    expect(state.savedPng).toBeNull()
    // Editing the description keeps the waiting preview until Enter or Try again starts a new run.
    fireEvent.change(screen.getByRole('textbox', { name: 'Picture description' }), {
      target: { value: 'a fox in space' }
    })
    expect(screen.queryByRole('button', { name: 'Use' })).not.toBeNull()
    const liveRegions = [...document.querySelectorAll('[aria-live="polite"]')]
    expect(liveRegions.some((node) => node.textContent === 'Generated picture ready: a fox')).toBe(
      true
    )

    // Newer valid paste in Settings replaces the bot picture and discards the waiting preview.
    pasteImageOn(screen.getByTestId('settings-root'), 'NEWER_PASTE')
    await waitFor(() => expect(state.savedPng).toBe('NEWER_PASTE'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use' })).toBeNull())

    await closePicker()
    await openPicker()
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull()
    expect(state.savedPng).toBe('NEWER_PASTE')
  })

  it('preserves a valid running generation across a canceled file chooser and a failed decode', async () => {
    const run = deferred<AvatarGenerationResult>()
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: async (): Promise<AvatarGenerationCapability> => ({
          agents: [{ agent: 'codex', status: 'ready' }]
        }),
        generate: () => run.promise,
        cancel: async () => {}
      }
    })
    refreshAvatarCapability({ fresh: true })

    render(<MountedSettings />)
    await openPicker()
    await startGeneration('a fox')
    await screen.findByRole('button', { name: 'Stop' })

    // Canceled file chooser (empty files) leaves the run active.
    const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!
    fireEvent.change(fileInput, { target: { files: [] } })
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeNull()

    // Failed decode on Settings paste reports an error toast but preserves the valid run.
    pasteImageOn(screen.getByTestId('settings-root'), 'BAD_IMAGE')
    await waitFor(() => expect(state.errorToasts.length).toBe(1))
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeNull()

    // The preserved run still finishes and Use saves it.
    run.resolve({
      ok: true,
      agent: 'codex',
      image: { mimeType: 'image/png', base64: btoa('VALID_GEN') }
    })
    const useButton = await screen.findByRole('button', { name: 'Use' })
    fireEvent.click(useButton)
    await waitFor(() => expect(state.savedPng).toBe('VALID_GEN'))
  })

  it('steps Escape one level per press, guards composing Escape, and clears stale no-agent error after automatic fallback', async () => {
    const [firstAgent, secondAgent] = AVATAR_IMAGE_AGENTS
    const freshProbe = deferred<AvatarGenerationCapability>()
    let freshRequested = false
    let runCount = 0
    const secondRun = deferred<AvatarGenerationResult>()
    const initial: AvatarGenerationCapability = {
      agents: [
        { agent: firstAgent, status: 'ready' },
        { agent: secondAgent, status: 'ready' }
      ]
    }
    vi.stubGlobal('api', {
      avatarGeneration: {
        capability: (options?: { fresh?: boolean }): Promise<AvatarGenerationCapability> => {
          if (options?.fresh) {
            freshRequested = true
            return freshProbe.promise
          }
          return Promise.resolve(initial)
        },
        generate: (): Promise<AvatarGenerationResult> => {
          runCount += 1
          if (runCount === 1) {
            return Promise.resolve({ ok: false, error: 'unavailable', agent: firstAgent })
          }
          return secondRun.promise
        },
        cancel: async () => {}
      }
    })
    refreshAvatarCapability()

    render(<MountedSettings />)
    await openPicker()
    fireEvent.click(await screen.findByRole('button', { name: 'Generate' }))
    const input = await screen.findByRole('textbox', { name: 'Picture description' })

    // Composing Escape must not close Generate.
    const composingEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true
    })
    Object.defineProperty(composingEsc, 'isComposing', { value: true })
    input.dispatchEvent(composingEsc)
    expect(screen.queryByRole('textbox', { name: 'Picture description' })).not.toBeNull()

    // Unavailable failure shows alert, then fresh probe falls back to secondAgent and clears stale error.
    fireEvent.change(input, { target: { value: 'a fox' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate picture' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(freshRequested).toBe(true))
    freshProbe.resolve({ agents: [{ agent: secondAgent, status: 'ready' }] })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())

    // Start a run, then resolve to preview: Esc #1 discards preview (prompt kept), Esc #2 returns to colors.
    fireEvent.click(screen.getByRole('button', { name: 'Generate picture' }))
    await screen.findByRole('button', { name: 'Stop' })
    secondRun.resolve({
      ok: true,
      agent: secondAgent,
      image: { mimeType: 'image/png', base64: btoa('PREVIEW_PNG') }
    })
    const useButton = await screen.findByRole('button', { name: 'Use' })
    useButton.focus()
    useButton.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Picture description' })).toHaveProperty(
      'value',
      'a fox'
    )

    // Esc #2 from typing returns to colors.
    screen
      .getByRole('textbox', { name: 'Picture description' })
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Picture description' })).toBeNull()
    )
  })
})
