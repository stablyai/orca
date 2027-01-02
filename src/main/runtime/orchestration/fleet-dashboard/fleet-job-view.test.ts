import { describe, expect, it } from 'vitest'
import { redactJobCommand } from './fleet-job-view'

describe('redactJobCommand', () => {
  it('shows only a plain program name and subcommand, never values', () => {
    expect(redactJobCommand('pnpm test')).toBe('pnpm test')
    expect(redactJobCommand('/usr/bin/make build')).toBe('make build')
    expect(redactJobCommand('TOKEN=abc123 pnpm test --filter x')).toBe('pnpm test …')
    expect(redactJobCommand("curl -H 'Authorization: Bearer abc' https://x.test")).toBe('curl …')
    expect(redactJobCommand('git clone https://user:pw@host.test/r.git')).toBe('git clone …')
    expect(redactJobCommand('deploy ghp_abcdefghijklmnopqrstuvwxyz0123')).toBe('deploy …')
    expect(redactJobCommand('deploy --token=abc')).toBe('deploy …')
    expect(redactJobCommand("'secret prog' run")).toBe('…')
    expect(redactJobCommand('A=1 B=2')).toBe('…')
  })
})
