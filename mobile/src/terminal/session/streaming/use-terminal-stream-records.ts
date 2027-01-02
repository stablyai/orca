import { useRef, useState } from 'react'
import type { TerminalModes, TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import { MobileTerminalDiagnostics } from '../mobile-terminal-diagnostics'
import { TerminalViewportResubscribeBudget } from './mobile-terminal-viewport-resubscribe'
import { TerminalResumeState } from './terminal-stream-resume'

/** What is known of each terminal's stream and its view, by handle. */
export function useTerminalStreamRecords() {
  // Keep pushed terminal modes synchronous for paste without another round trip.
  const ptyModesRef = useRef<Map<string, TerminalModes>>(new Map())
  const terminalCwdRef = useRef<Map<string, string>>(new Map())
  const initialModesSeenRef = useRef<Set<string>>(new Set())
  const terminalRefs = useRef<Map<string, TerminalWebViewHandle>>(new Map())
  const terminalUnsubsRef = useRef<Map<string, () => void>>(new Map())
  const subscribingHandlesRef = useRef<Set<string>>(new Set())
  // Track explicit user terminal opens across deferred WebView-ready/layout retries until subscribe sends.
  const explicitOpenHandlesRef = useRef<Set<string>>(new Set())
  const leaseOnlyHandlesRef = useRef<Set<string>>(new Set())
  const initializedHandlesRef = useRef<Set<string>>(new Set())
  const terminalDiagnosticsRef = useRef(new MobileTerminalDiagnostics())
  const viewportResubscribeBudgetRef = useRef(new TerminalViewportResubscribeBudget())
  // Wait for web-ready: hidden iOS WebViews can defer JS and otherwise queue init before rendering.
  const webReadyHandlesRef = useRef<Set<string>>(new Set())
  const subscribeSeqRef = useRef<Map<string, number>>(new Map())
  // Reject stale layout sequences; large gaps reset the mark for fresh subscriptions/server restarts.
  const layoutSeqRef = useRef<Map<string, number>>(new Map())
  const [terminalResume] = useState(() => new TerminalResumeState())
  return {
    ptyModesRef,
    terminalCwdRef,
    initialModesSeenRef,
    terminalRefs,
    terminalUnsubsRef,
    subscribingHandlesRef,
    explicitOpenHandlesRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    viewportResubscribeBudgetRef,
    webReadyHandlesRef,
    subscribeSeqRef,
    layoutSeqRef,
    terminalResume
  }
}
