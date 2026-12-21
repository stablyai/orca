// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { I18nProvider } from '../../i18n/I18nProvider'
import { registerLibrary } from '../../../../../resources/plugins/launch/quibo.quibo-factory/worker/library.mjs'
import LibraryPage from './LibraryPage'

type Command = (args?: Record<string, unknown>) => Promise<unknown>

const roots: string[] = []

async function libraryFolder(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'library-page-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return root
}

async function workerLibrary(libraryFolders: string): Promise<unknown> {
  const commands = new Map<string, Command>()
  registerLibrary({
    commands: { register: (id: string, fn: Command) => commands.set(id, fn) },
    settings: {
      get: async (key: string) => (key === 'libraryFolders' ? libraryFolders : undefined)
    }
  } as never)
  return commands.get('library')?.()
}

function renderPage(items: unknown): void {
  vi.stubGlobal('api', { plugins: { invokeCommand: async () => items } })
  render(
    <I18nProvider>
      <TooltipProvider>
        <LibraryPage />
      </TooltipProvider>
    </I18nProvider>
  )
}

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('LibraryPage with libraryFolders', () => {
  it('shows the knowledge files the worker indexes from a configured folder', async () => {
    const root = await libraryFolder({
      'knowledge/onboarding.md': '# Team onboarding\n\nRequest access first.\n',
      'notes/ignored.md': '# Not indexed\n'
    })
    renderPage(await workerLibrary(`org=${root}`))

    await act(async () => {})
    expect(screen.getAllByText('Team onboarding').length).toBeGreaterThan(0)
    expect(screen.queryByText('Not indexed')).toBeNull()
  })

  it('shows no entries when no library folder is configured', async () => {
    renderPage(await workerLibrary(''))

    await act(async () => {})
    expect(screen.queryByText('Team onboarding')).toBeNull()
    expect(screen.getByText('Nothing indexed here yet.')).toBeTruthy()
  })
})
