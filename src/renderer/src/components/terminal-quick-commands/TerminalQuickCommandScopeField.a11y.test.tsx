// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TerminalQuickCommandScopeField } from './TerminalQuickCommandScopeField'

afterEach(cleanup)

it('names the scope radio group by its visible label', () => {
  render(
    <TerminalQuickCommandScopeField
      disabled={false}
      repos={[]}
      selectedScope={{ type: 'global' }}
      selectedRepoId=""
      selectedRepoMissing={false}
      lastRepoScopeId={null}
      rememberRepoScopeId={() => undefined}
      setDraft={() => undefined}
    />
  )
  expect(screen.getByRole('radiogroup', { name: 'Scope' })).toBeTruthy()
})
