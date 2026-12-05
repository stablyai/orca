import { describe, expect, it } from 'vitest'
import { LspStartupNoticeDeduplicator } from './lsp-startup-notice-deduplicator'

describe('LspStartupNoticeDeduplicator', () => {
  it('suppresses repeated reasons per scope until cleared by retry or server success, while notifying on new reasons or scopes', () => {
    const deduplicator = new LspStartupNoticeDeduplicator()
    const javaScope = { worktreePath: 'C:\\repo', languageId: 'java' }
    const sameWindowsScope = { worktreePath: 'C:/repo', languageId: 'java' }
    const otherWorktree = { worktreePath: 'C:\\other-repo', languageId: 'java' }
    const kotlinScope = { worktreePath: 'C:\\repo', languageId: 'kotlin' }
    const java21Reason = 'jdtls requires Java 25+, but is running on Java 21.0.13.1 (set JAVA_HOME)'

    expect(deduplicator.shouldNotify(javaScope, java21Reason)).toBe(true)
    // Post-cooldown auto-retries with the same reason must not re-toast, even across slash styles.
    expect(deduplicator.shouldNotify(javaScope, java21Reason)).toBe(false)
    expect(deduplicator.shouldNotify(sameWindowsScope, java21Reason)).toBe(false)

    // Independent scopes still notify.
    expect(deduplicator.shouldNotify(otherWorktree, java21Reason)).toBe(true)
    expect(
      deduplicator.shouldNotify(kotlinScope, 'kotlin-lsp exited during startup (code 1)')
    ).toBe(true)

    // A different failure reason for the same scope notifies again.
    expect(deduplicator.shouldNotify(javaScope, 'jdtls exited during startup (code 1)')).toBe(true)
    expect(deduplicator.shouldNotify(javaScope, 'jdtls exited during startup (code 1)')).toBe(false)

    // Clearing the scope (Try again click or subsequent server open success) re-arms notifications.
    deduplicator.clear(sameWindowsScope)
    expect(deduplicator.shouldNotify(javaScope, 'jdtls exited during startup (code 1)')).toBe(true)
    // Clearing one scope does not reset other scopes.
    expect(deduplicator.shouldNotify(otherWorktree, java21Reason)).toBe(false)

    const equinoxReason = (log: string): string =>
      `jdtls exited during startup (code 13): See the log file /cache/configuration/${log}`
    expect(deduplicator.shouldNotify(javaScope, equinoxReason('1795949246709.log.'))).toBe(true)
    expect(deduplicator.shouldNotify(javaScope, equinoxReason('1795949309112.log.'))).toBe(false)
  })

  it('keeps one toast id per scope until that toast is released', () => {
    const deduplicator = new LspStartupNoticeDeduplicator()
    const javaScope = { worktreePath: 'C:\\repo', languageId: 'java' }
    const sameWindowsScope = { worktreePath: 'C:/repo', languageId: 'java' }
    const kotlinScope = { worktreePath: 'C:\\repo', languageId: 'kotlin' }

    const first = deduplicator.toastIdFor(javaScope)
    expect(deduplicator.toastIdFor(sameWindowsScope)).toBe(first)
    expect(deduplicator.toastIdFor(kotlinScope)).not.toBe(first)

    deduplicator.releaseToast(javaScope, first)
    const second = deduplicator.toastIdFor(javaScope)
    expect(second).not.toBe(first)
    // The old toast's late dismiss callback leaves the new id in place.
    deduplicator.releaseToast(javaScope, first)
    expect(deduplicator.toastIdFor(javaScope)).toBe(second)

    // A server start takes the id once; the next failure gets a fresh one.
    expect(deduplicator.takeToastId(sameWindowsScope)).toBe(second)
    expect(deduplicator.takeToastId(javaScope)).toBeUndefined()
    const third = deduplicator.toastIdFor(javaScope)
    expect(third).not.toBe(second)
    deduplicator.releaseToast(javaScope, second)
    expect(deduplicator.toastIdFor(javaScope)).toBe(third)
  })
})
