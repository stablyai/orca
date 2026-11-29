import { describe, expect, it } from 'vitest'
import {
  mergeExtraAgentArgs,
  parseExtraAgentArgs,
  type MergedAgentArgs
} from './automation-extra-agent-args'

/** The launch argv, so a duplicate or dropped flag is visible rather than inferred. */
const merged = (defaultArgs: string | null | undefined, extraAgentArgs: string): MergedAgentArgs =>
  mergeExtraAgentArgs({ agent: 'omp', defaultArgs, extraAgentArgs, shell: 'posix' })

describe('omp extra agent args merge', () => {
  it('replaces a default --thinking and keeps the model', () => {
    expect(merged('--model acme/x --thinking low', '--thinking high')).toEqual({
      ok: true,
      agentArgs: "'--model' 'acme/x' '--thinking' 'high'"
    })
  })

  it('replaces a default written in the equals spelling', () => {
    expect(merged('--model=acme/x --thinking=low', '--thinking=high')).toEqual({
      ok: true,
      agentArgs: "'--model=acme/x' '--thinking' 'high'"
    })
  })

  it('adds --thinking where the defaults carried none', () => {
    expect(merged('--model acme/x', '--thinking high')).toEqual({
      ok: true,
      agentArgs: "'--model' 'acme/x' '--thinking' 'high'"
    })
  })

  it('leaves one --thinking when the extras name a model too', () => {
    expect(merged('--thinking low', '--model acme/x --thinking high')).toEqual({
      ok: true,
      agentArgs: "'--model' 'acme/x' '--thinking' 'high'"
    })
  })

  it('keeps the defaults when no extras are saved', () => {
    expect(merged('--model acme/x --thinking low', '   ')).toEqual({
      ok: true,
      agentArgs: '--model acme/x --thinking low'
    })
  })

  it('refuses a level OMP does not list instead of merging it', () => {
    expect(merged('--model acme/x', '--thinking bogus').ok).toBe(false)
    const parsed = parseExtraAgentArgs({ agent: 'omp', extraAgentArgs: '--thinking bogus' })
    expect(parsed.ok === false && parsed.errorCode).toBe('invalid')
  })
})
