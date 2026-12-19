// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GOOGLE_HOST_COPY } from '../../../../../shared/host-copy/google-host-copy'

// The UI in zh-Hant: only the keys this card shows.
const zhHant: Record<string, string> = {
  'hostCopy.googleSignInExpired': 'Google 登入已過期。請在 Orca 中重新開始。',
  'hostCopy.googleSignInNetwork': 'Orca 無法從這部電腦連線至 Google。',
  'bots.google.accessBlocked': '看到「存取遭封鎖」？'
}
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback: string) => zhHant[key] ?? fallback
}))

import { GoogleSignInFailed } from './GoogleSignInTrouble'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function show(error: string, errorCode?: string): { alert: string; offersNewApp: boolean } {
  act(() =>
    root.render(<GoogleSignInFailed error={error} errorCode={errorCode} onNewApp={() => {}} />)
  )
  return {
    alert: container.querySelector('[role="alert"]')?.textContent ?? '',
    offersNewApp: container.textContent?.includes('看到「存取遭封鎖」？') ?? false
  }
}

describe('GoogleSignInFailed in zh-Hant', () => {
  it('translates an expired sign-in by its code and still offers a new app', () => {
    expect(show(GOOGLE_HOST_COPY.googleSignInExpired, 'googleSignInExpired')).toEqual({
      alert: 'Google 登入已過期。請在 Orca 中重新開始。',
      offersNewApp: true
    })
  })

  it('still offers a new app for an older host that sent only the English', () => {
    expect(show(GOOGLE_HOST_COPY.googleSignInExpired)).toEqual({
      alert: GOOGLE_HOST_COPY.googleSignInExpired,
      offersNewApp: true
    })
  })

  it('translates other coded failures without the new-app line, and keeps uncoded English', () => {
    expect(show(GOOGLE_HOST_COPY.googleSignInNetwork, 'googleSignInNetwork')).toEqual({
      alert: 'Orca 無法從這部電腦連線至 Google。',
      offersNewApp: false
    })
    expect(show('Something else went wrong.', 'newerHostCode')).toEqual({
      alert: 'Something else went wrong.',
      offersNewApp: false
    })
  })
})
