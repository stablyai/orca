// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  beginPdfReaderIntent,
  recordPdfReaderMovement,
  registerPdfReader
} from '@/components/editor/pdf/pdf-reader-intent'
import { beginLinkOpenRequest, takeLinkOpenOrder } from '@/lib/links/link-open-request'
import { prepareRoutedPdfRequest } from './bot-open-target'

it('keeps tracking the reader for the newer citation when an older routed one is handled late', () => {
  const unregister = registerPdfReader('report', 'view')
  const olderOrder = takeLinkOpenOrder()
  const newer = beginPdfReaderIntent(beginLinkOpenRequest())
  prepareRoutedPdfRequest(
    {
      hostId: 'local',
      homeWorkspaceKey: 'folder:home',
      botId: 'bot',
      target: { kind: 'file', path: '/bot/report.pdf', pdfPage: 14, confined: true }
    },
    beginLinkOpenRequest(olderOrder)
  )
  recordPdfReaderMovement('report', 'view')
  expect(newer.hasMoved('report', 'view')).toBe(true)
  newer.dispose()
  unregister()
})
