// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { MentionTextarea } from './mentions/textarea'
import { RightPanelCommentComposer } from '@/components/right-sidebar/checks-panel/comments/right-panel-comment-composer'

afterEach(cleanup)

describe('pull request comment textareas have accessible names', () => {
  it('names the pull request comment textarea', () => {
    render(
      <MentionTextarea
        value=""
        onValueChange={() => {}}
        placeholder="Add a comment…"
        rows={3}
        mentionOptions={[]}
        textareaRef={{ current: null }}
      />
    )
    expect(screen.getByRole('combobox', { name: 'Add a comment…' })).toBeTruthy()
  })

  it('names the right-panel comment composer textarea', () => {
    render(
      <TooltipProvider>
        <RightPanelCommentComposer
          placeholder="Add a PR comment"
          submitLabel="Comment"
          onSubmit={async () => ({ ok: true })}
        />
      </TooltipProvider>
    )
    expect(screen.getByRole('textbox', { name: 'Add a PR comment' })).toBeTruthy()
  })
})
