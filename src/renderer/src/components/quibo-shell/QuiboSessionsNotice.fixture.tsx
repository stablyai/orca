import { defineFixture } from '../../component-fixtures/component-fixture'
import type { QuiboSessionsState } from './quibo-computer-sessions'
import { QuiboSessionsNotice } from './QuiboSessionsNotice'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'

function noticeFixture(state: QuiboSessionsState) {
  return defineFixture({
    width: 640,
    render: () => (
      <div
        className="dark flex h-[220px] bg-background"
        style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
      >
        <QuiboSessionsNotice reading={{ state, computers: ['studio-mac'] }} onRetry={() => {}} />
      </div>
    )
  })
}

export const connecting = noticeFixture('connecting')
export const loading = noticeFixture('loading')
export const offline = noticeFixture('offline')
export const unread = noticeFixture('unread')
