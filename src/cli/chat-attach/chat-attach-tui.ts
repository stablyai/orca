import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { ANSI } from './chat-attach-ansi'
import {
  applyComposerTextEdit,
  createChatAttachInputParser,
  parseComposerSubmit,
  type ChatAttachInputEvent
} from './chat-attach-input'
import { createPromptController, promptRenderKey } from './chat-attach-prompt-controller'
import { buildAttachFooter, formatPromptContextLines } from './chat-attach-prompt-render'
import {
  capTailLinesToRows,
  countVisualRows,
  formatAttachHeader,
  formatStatusLine,
  partitionJournalLines,
  type FlushedJournalCursor
} from './chat-attach-render'
import { createChatAttachSession, resolveChatAttachTarget } from './chat-attach-session'

export async function runChatAttachTui(args: {
  client: RuntimeClient
  rawSessionId: string
}): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new RuntimeClientError('invalid_argument', '`orca chat attach` requires a TTY.')
  }
  const target = await resolveChatAttachTarget(args.client, args.rawSessionId)

  let notice: string | null = null
  let noticeTimer: NodeJS.Timeout | null = null
  let renderTimer: NodeJS.Timeout | null = null
  let composerText = ''
  let lastLiveRows = 0
  let lastEpoch: string | null = null
  let flushedCursor: FlushedJournalCursor | null = null
  let flushedPromptKey: string | null = null
  let renderedPromptKey: string | null = null
  let suppressChunk = false
  let lastCtrlCAt = 0
  let closed = false

  const scheduleRender = (): void => {
    if (closed || renderTimer) {
      return
    }
    renderTimer = setTimeout(() => {
      renderTimer = null
      render()
    }, 16)
  }

  const showNotice = (msg: string): void => {
    notice = msg
    clearTimeout(noticeTimer ?? undefined)
    noticeTimer = setTimeout(() => {
      notice = noticeTimer = null
      scheduleRender()
    }, 4000)
    scheduleRender()
  }

  const session = createChatAttachSession({
    client: args.client,
    target,
    onStateChange: scheduleRender,
    onNotice: showNotice
  })
  let resolveExit = () => {}
  const exitPromise = new Promise<void>((resolve) => void (resolveExit = resolve))

  const detach = (): void => {
    if (closed) {
      return
    }
    closed = true
    clearTimeout(noticeTimer ?? undefined)
    clearTimeout(renderTimer ?? undefined)
    parser.dispose()
    session.dispose()
    process.stdin.off('data', onData)
    process.stdout.off('resize', onResize)
    process.off('SIGTERM', detach).off('SIGHUP', detach)
    process.stdout.write(
      `${ANSI.bracketedPasteOff}${ANSI.showCursor}\n\x1b[2mDetached from chat.\x1b[0m\n`
    )
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(false)
    }
    process.stdin.pause()
    resolveExit()
  }

  const eraseLiveRegion = (): string =>
    lastLiveRows <= 0 ? '' : `\r${lastLiveRows > 1 ? `\x1b[${lastLiveRows - 1}A` : ''}\x1b[J`

  const render = (): void => {
    if (closed) {
      return
    }
    const cols = Math.max(1, process.stdout.columns || 80)
    const rows = Math.max(3, process.stdout.rows || 24)
    const state = session.getState()
    const working = session.isWorking()
    const activePrompt = session.pendingPrompts()[0]
    const promptUi = prompts.sync(activePrompt)

    let prefixFlush = ''
    if (state.epoch !== null && state.epoch !== lastEpoch) {
      if (lastEpoch !== null) {
        prefixFlush += '\n\x1b[2m─── Conversation reset ───\x1b[0m\n'
      }
      lastEpoch = state.epoch
      flushedCursor = null
      flushedPromptKey = null
    }

    const { settledLines, liveLines, nextCursor } = partitionJournalLines({
      items: state.items,
      submissions: state.submissions,
      isWorking: working,
      actionablePromptIds: state.actionablePromptIds,
      flushedCursor
    })
    flushedCursor = nextCursor
    if (settledLines.length > 0) {
      prefixFlush += `${settledLines.join('\n')}\n`
    }

    const promptKey = promptRenderKey(activePrompt, promptUi)
    if (activePrompt && promptUi && promptKey !== flushedPromptKey) {
      const ctxLines = formatPromptContextLines(activePrompt, promptUi.questionIndex)
      if (ctxLines.length > 0) {
        prefixFlush += `${ctxLines.join('\n')}\n`
      }
      flushedPromptKey = promptKey
    } else if (!activePrompt) {
      flushedPromptKey = null
    }

    const maxDynamicRows = Math.max(1, rows - 1)
    const statusLine = formatStatusLine({
      state,
      working,
      contactLost: session.isContactLost(),
      failedFinally: session.isFailedFinally(),
      stopping: session.isStopping(),
      notice
    })
    const footerLines = buildAttachFooter({
      activePrompt,
      promptUi,
      asyncQuestion: session.openAsyncQuestion(),
      statusLine,
      composerText,
      cols
    })

    const cappedFooter = capTailLinesToRows(footerLines, cols, maxDynamicRows)
    const liveBudget = Math.max(0, maxDynamicRows - countVisualRows(cappedFooter, cols))
    const cappedLive = liveBudget > 0 ? capTailLinesToRows(liveLines, cols, liveBudget) : []
    const dynamicLines = capTailLinesToRows([...cappedLive, ...cappedFooter], cols, maxDynamicRows)

    process.stdout.write(
      `${ANSI.syncStart}${eraseLiveRegion()}${prefixFlush}${dynamicLines.join('\n')}${ANSI.syncEnd}`
    )
    lastLiveRows = countVisualRows(dynamicLines, cols)
    renderedPromptKey = promptKey
  }

  const prompts = createPromptController({
    session,
    onRender: scheduleRender,
    onRenderNow: render,
    onNotice: showNotice,
    onDetach: detach
  })

  const handleComposerKey = (event: ChatAttachInputEvent): void => {
    const edited = applyComposerTextEdit(composerText, event)
    if (edited !== null) {
      composerText = edited
      scheduleRender()
      return
    }
    if (event.type === 'ctrl') {
      if (event.key === 'd' || event.key === 'q') {
        detach()
      } else if (event.key === 'c') {
        const now = Date.now()
        if (session.isWorking()) {
          if (now - lastCtrlCAt < 1500) {
            detach()
          } else {
            lastCtrlCAt = now
            void session.cancel()
          }
        } else if (composerText.length > 0) {
          composerText = ''
          scheduleRender()
        } else {
          detach()
        }
      }
      return
    }
    if (event.type === 'escape') {
      const asyncQ = session.openAsyncQuestion()
      if (asyncQ) {
        void session.skipAsyncQuestions(asyncQ.itemId)
      }
      return
    }
    if (event.type === 'enter') {
      const cmd = parseComposerSubmit(composerText, event.alt)
      if (cmd.kind === 'detach') {
        detach()
        return
      }
      const draft = composerText
      composerText = ''
      if (cmd.kind === 'stop') {
        void session.cancel()
      } else if (cmd.kind === 'now-usage') {
        showNotice('Usage: /now <message>')
        return
      } else {
        void session.send(cmd.text, { now: cmd.now }).then((res) => {
          if (res.restoreDraft && composerText.length === 0) {
            composerText = draft
            scheduleRender()
          }
        })
      }
    }
    scheduleRender()
  }

  const parser = createChatAttachInputParser((event) => {
    if (suppressChunk) {
      return
    }
    if (event.type === 'ctrl' && (event.key === 'd' || event.key === 'q')) {
      detach()
      return
    }
    const activePrompt = session.pendingPrompts()[0]
    const currentKey = promptRenderKey(activePrompt, prompts.sync(activePrompt))
    // Suppress the entire buffered chunk when prompt/sub-question visibility changed in either direction.
    if (currentKey !== renderedPromptKey) {
      render()
      suppressChunk = true
      return
    }
    if (activePrompt) {
      prompts.handleKey(activePrompt, event, renderedPromptKey)
      if (promptRenderKey(activePrompt, prompts.getUi()) !== renderedPromptKey) {
        render()
        suppressChunk = true
      }
    } else {
      handleComposerKey(event)
    }
  })

  const onData = (chunk: string): void => {
    suppressChunk = false
    parser.feed(chunk)
  }
  const onResize = (): void => {
    renderedPromptKey = '__resized__'
    process.stdout.write(`${ANSI.syncStart}${eraseLiveRegion()}${ANSI.syncEnd}`)
    lastLiveRows = 0
    scheduleRender()
  }

  process.stdout.write(`${ANSI.bracketedPasteOn}${formatAttachHeader(target)}`)
  try {
    process.stdin.setEncoding('utf8').setRawMode(true)
    process.stdin.resume().on('data', onData)
    process.stdout.on('resize', onResize)
    process.on('SIGTERM', detach).on('SIGHUP', detach)
    render()
    await exitPromise
  } finally {
    detach()
  }
}
