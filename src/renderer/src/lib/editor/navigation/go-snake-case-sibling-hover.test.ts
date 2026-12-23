import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearComposerPsr4Cache } from './language-import-resolvers'
import {
  clearDefinitionResolutionCache,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

const MAIN_PATH = '/repo/pkg/user/main.go'
const SERVICE_PATH = '/repo/pkg/user/user_service.go'
const SERVICE_SOURCE = [
  'package user',
  '// UserService handles users.',
  'type UserService struct{}',
  ''
].join('\n')

function createHost(
  listed: string[],
  siblings: Record<string, string> = { [SERVICE_PATH]: SERVICE_SOURCE }
): DefinitionSearchHost & { searchFiles: ReturnType<typeof vi.fn> } {
  const files: Record<string, string> = {
    [MAIN_PATH]: 'package user\nfunc boot() UserService { return UserService{} }\n',
    ...siblings
  }
  const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
  return {
    searchFiles,
    readFile: async (filePath) => (files[filePath] ? { content: files[filePath] } : null),
    pathsExist: async (paths) => paths.map((filePath) => filePath in files),
    listDir: async () => listed.map((name) => ({ name, isDirectory: false }))
  }
}

function hoverUserService(host: DefinitionSearchHost) {
  const lineText = 'func boot() UserService { return UserService{} }'
  return resolveSymbolHoverPreview(
    {
      worktreePath: '/repo',
      filePath: MAIN_PATH,
      relativePath: 'pkg/user/main.go',
      languageId: 'go',
      sourceText: 'package user\nfunc boot() UserService { return UserService{} }\n',
      lineText,
      lineNumber: 2,
      column: lineText.indexOf('UserService') + 1,
      symbolName: 'UserService'
    },
    host,
    () => 'go'
  )
}

describe('Go same-package sibling hover with snake_case filenames', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
  })

  it('probes user_service.go for UserService', async () => {
    const host = createHost(['main.go', 'user_service.go'])

    const hover = await hoverUserService(host)

    expect(hover).toEqual({
      signature: 'type UserService struct{}',
      docComment: 'UserService handles users.',
      locationLabel: 'pkg/user/user_service.go:3',
      fenceLanguage: 'go'
    })
    expect(host.searchFiles).not.toHaveBeenCalled()
  })

  it('ranks user_service.go ahead of more than 24 unrelated package files', async () => {
    const decoys = Array.from({ length: 24 }, (_, index) => `aaa${index}.go`)
    const host = createHost([...decoys, 'main.go', 'user_service.go'])
    const readPaths: string[] = []

    const hover = await hoverUserService({
      ...host,
      readFile: async (filePath) => {
        readPaths.push(filePath)
        return filePath === SERVICE_PATH ? { content: SERVICE_SOURCE } : null
      }
    })

    expect(hover?.locationLabel).toBe('pkg/user/user_service.go:3')
    expect(readPaths.length).toBeGreaterThan(0)
    expect(readPaths.every((filePath) => filePath === SERVICE_PATH)).toBe(true)
  })

  it('reads user_service.go before the partial match service.go', async () => {
    const host = createHost(['main.go', 'service.go', 'user_service.go'], {
      '/repo/pkg/user/service.go': 'package user\ntype Service struct{}\n',
      [SERVICE_PATH]: SERVICE_SOURCE
    })
    const readFile = vi.spyOn(host, 'readFile')

    const hover = await hoverUserService(host)

    expect(hover?.locationLabel).toBe('pkg/user/user_service.go:3')
    expect(readFile).not.toHaveBeenCalledWith('/repo/pkg/user/service.go')
  })

  it('falls back to user.go when user_service.go does not declare the type', async () => {
    const host = createHost(['main.go', 'user.go', 'user_service.go'], {
      '/repo/pkg/user/user.go': SERVICE_SOURCE,
      [SERVICE_PATH]: 'package user\nfunc helper() {}\n'
    })

    const hover = await hoverUserService(host)

    expect(hover?.locationLabel).toBe('pkg/user/user.go:3')
  })
})
