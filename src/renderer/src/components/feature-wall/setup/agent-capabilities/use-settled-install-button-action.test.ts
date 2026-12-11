// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BundledSkillInstallActionState } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import { useSettledInstallButtonAction } from './use-settled-install-button-action'

type Input = BundledSkillInstallActionState | 'disconnected-host' | undefined
const LOADING: BundledSkillInstallActionState = { kind: 'loading' }

function render(initial: Input) {
  return renderHook(
    (input: Input) =>
      useSettledInstallButtonAction(
        // Like the planner hook, a disconnected managed host yields a fresh object every render.
        input === 'disconnected-host' ? { kind: 'unsupported', reason: 'connect-host' } : input
      ),
    { initialProps: initial }
  )
}

afterEach(cleanup)

describe('useSettledInstallButtonAction', () => {
  it('keeps the last planned button action while a re-plan loads', () => {
    const replace: BundledSkillInstallActionState = { kind: 'replace', paths: ['/home/u/skill'] }
    const { result, rerender } = render(replace)
    rerender(LOADING)
    expect(result.current).toBe(replace)

    const run: BundledSkillInstallActionState = { kind: 'run' }
    rerender(run)
    expect(result.current).toBe(run)
  })

  it('does not carry a state that hides the button into a re-plan', () => {
    const { result, rerender } = render({ kind: 'run' })
    rerender({ kind: 'none' })
    rerender(LOADING)
    expect(result.current).toBe(LOADING)

    rerender('disconnected-host')
    expect(result.current).toEqual({ kind: 'unsupported', reason: 'connect-host' })
    rerender(LOADING)
    expect(result.current).toBe(LOADING)
  })

  it('drops the last planned action once nothing is being planned', () => {
    const replace: BundledSkillInstallActionState = { kind: 'replace', paths: ['/home/u/skill'] }
    const { result, rerender } = render(replace)
    rerender(LOADING)
    expect(result.current).toBe(replace)
    // Why: deselecting every card passes undefined; reselecting starts a fresh plan.
    rerender(undefined)
    expect(result.current).toBeUndefined()
    rerender(LOADING)
    expect(result.current).toBe(LOADING)
  })
})
