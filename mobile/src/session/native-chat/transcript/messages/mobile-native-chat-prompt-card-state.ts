import { createContext, useMemo } from 'react'

export type MobileNativeChatPromptCardState =
  | { phase: 'shown' | 'folded'; kind: 'ask' }
  | { phase: 'shown' | 'folded'; kind: 'question'; itemId: string; questionCount: number }

export type MobileNativeChatPromptRowTarget =
  | { kind: 'ask' }
  | { kind: 'question'; itemId: string; questionCount: number }

export function matchesMobileNativeChatPromptCard(
  cardState: MobileNativeChatPromptCardState | null,
  target: MobileNativeChatPromptRowTarget | undefined
): 'shown' | 'folded' | null {
  if (!cardState || !target || cardState.kind !== target.kind) {
    return null
  }
  if (cardState.kind === 'question' && target.kind === 'question') {
    return cardState.itemId === target.itemId && cardState.questionCount === target.questionCount
      ? cardState.phase
      : null
  }
  return cardState.phase
}

export function useMobileNativeChatPromptCardState(args: {
  ask?: unknown
  askRequiresTerminal: boolean
  permission?: unknown
  question?: { prompt?: { itemId: string }; questions: readonly unknown[] } | null
  promptShown: boolean
  collapsed?: unknown
}): MobileNativeChatPromptCardState | null {
  const hasAsk = args.ask != null
  const hasPermission = args.permission != null
  const questionItemId = args.question?.prompt?.itemId ?? null
  const questionCount = args.question?.questions.length ?? 0
  const hasCollapsedPrompt = args.collapsed != null
  const { askRequiresTerminal, promptShown } = args
  return useMemo<MobileNativeChatPromptCardState | null>(() => {
    const phase = promptShown ? 'shown' : hasCollapsedPrompt ? 'folded' : null
    if (!phase) {
      return null
    }
    if (hasAsk) {
      return askRequiresTerminal ? null : { phase, kind: 'ask' }
    }
    if (hasPermission) {
      return null
    }
    if (questionItemId !== null) {
      return { phase, kind: 'question', itemId: questionItemId, questionCount }
    }
    return null
  }, [
    hasAsk,
    askRequiresTerminal,
    hasPermission,
    questionItemId,
    questionCount,
    promptShown,
    hasCollapsedPrompt
  ])
}

/** Which question card is on screen or folded into its strip; null when no question card owns a row. */
export const MobileNativeChatPromptCardStateContext =
  createContext<MobileNativeChatPromptCardState | null>(null)
