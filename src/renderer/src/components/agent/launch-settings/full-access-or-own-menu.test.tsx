// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFullAccessOrOwnMenu } from './AgentPermissionChoiceItems'

const team = vi.hoisted(() => ({ blocked: false }))
vi.mock('@/lib/orca-team-policy', () => ({ useOrcaTeamFeatureBlocked: () => team.blocked }))
afterEach(() => {
  team.blocked = false
})

it('shows a saved Full access as a selected Ask while the team blocks it', () => {
  const menu = (saved: 'full-access' | 'own' | null) =>
    renderHook(() => useFullAccessOrOwnMenu(saved)).result.current
  expect(menu('full-access')).toEqual({ value: 'full-access', choices: ['full-access', 'own'] })
  team.blocked = true
  expect(menu('full-access')).toEqual({ value: 'ask', choices: ['ask', 'own'] })
  expect(menu('own')).toEqual({ value: 'own', choices: ['own'] })
  expect(menu(null)).toEqual({ value: '', choices: ['own'] })
})
