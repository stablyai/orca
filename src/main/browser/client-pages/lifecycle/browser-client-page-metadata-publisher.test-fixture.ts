import { expect } from 'vitest'
import type { BrowserClientPageMetadataParams } from '../../../../shared/browser/client-hosting/browser-client-page-metadata-protocol'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import type { BrowserClientPageGuestDetails } from './browser-client-page-metadata-publisher'

/** A hosted page no window shows, through the real command executor; only its guest is fake. */
export async function hostUnshownPage(settle: () => Promise<unknown>) {
  const signal = new AbortController().signal
  const harness = createHarness()
  const sent: BrowserClientPageMetadataParams[] = []
  const passive: boolean[] = []
  let answer: () => Promise<{ accepted: boolean }> = async () => ({ accepted: true })
  let notify = (_browserPageId: string): void => {}
  let guest: BrowserClientPageGuestDetails = {
    browserPageId: 'page-a',
    webContentsId: 101,
    revision: 1,
    navigationRevision: 1,
    kind: 'snapshot',
    url: 'about:blank',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    errorPage: false,
    loadError: null,
    hasCertificateFailure: false,
    icon: null,
    openingUrl: null,
    watched: false
  }
  const executor = new BrowserClientPageCommandExecutor({
    ...harness.dependencies,
    pageMetadata: {
      observe: (listener) => {
        notify = listener
        return () => {
          notify = () => {}
        }
      },
      read: () => guest,
      publish: (params, idlePassive) => {
        sent.push(params)
        passive.push(idlePassive)
        return answer()
      }
    }
  })
  expect(await executor.handle(createCommand('createPage'), signal)).toEqual({
    status: 'completed'
  })
  await settle()
  sent.length = 0
  passive.length = 0
  return {
    executor,
    close: () => Promise.all([harness.executor.close(), executor.close()]),
    sent,
    /** Whether each send was marked as not holding an idle host awake. */
    passive,
    answerWith: (next: typeof answer) => {
      answer = next
    },
    /** Another hosted page, whose guest shows the same document. */
    open: (browserPageId: string) =>
      executor.handle({ ...createCommand('createPage'), browserPageId }, signal),
    notify: (browserPageId: string) => notify(browserPageId),
    guestShows: (next: Partial<BrowserClientPageGuestDetails>) => {
      guest = { ...guest, ...next }
      notify(guest.browserPageId)
    }
  }
}
