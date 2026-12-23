import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listDirOf } from './navigation-host.test-fixture'
import {
  clearJavaSiblingDirCache,
  findJavaMainSourceTypeFile,
  listJavaPackageSiblingFiles
} from './package-sibling-resolver'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

const TEST_DIR = 'svc/src/test/java/com/acme/app'
const MAIN_DIR = 'svc/src/main/java/com/acme/app'
const TEST_FILE = `${TEST_DIR}/MainTest.java`
const MAIN_FILE = `${MAIN_DIR}/Helper.java`
const TEST_HELPER = `${TEST_DIR}/Helper.java`
const TEST_SOURCE = 'package com.acme.app;\nclass MainTest { Helper helper; }\n'

function helperSource(packageName: string, doc: string): string {
  return [`package ${packageName};`, `/** ${doc} */`, 'public class Helper {}', ''].join('\n')
}

function fixtureFiles(): Record<string, string> {
  return {
    [`/repo/${MAIN_FILE}`]: helperSource('com.acme.app', 'Shared helper for app tests.'),
    [`/repo/${TEST_FILE}`]: TEST_SOURCE
  }
}

function createHost(files: Record<string, string>) {
  return {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    readFile: async (filePath: string) => (files[filePath] ? { content: files[filePath] } : null),
    pathsExist: async (paths: string[]) => paths.map((filePath) => filePath in files),
    listDir: listDirOf(files)
  }
}

function lookup(relativePath: string, sourceText: string, lineText: string, symbolName: string) {
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId: 'java',
    sourceText,
    lineText,
    lineNumber: sourceText.split('\n').indexOf(lineText) + 1,
    column: lineText.indexOf(symbolName) + 1,
    symbolName
  }
}

async function resolveHelper(files: Record<string, string>) {
  const host = createHost(files)
  const sourceText = files[`/repo/${TEST_FILE}`]
  const request = lookup(TEST_FILE, sourceText, 'class MainTest { Helper helper; }', 'Helper')
  const targets = await resolveSymbolDefinitions({ ...request, disableWorkspaceSearch: true }, host)
  const hover = await resolveSymbolHoverPreview(request, host, () => 'java')
  return {
    definitions: targets.map((target) => `${target.relativePath}:${target.line}`),
    hover: hover?.locationLabel,
    docComment: hover?.docComment
  }
}

describe('Java same-package classes across source roots', () => {
  beforeEach(() => {
    clearJavaSiblingDirCache()
    clearDefinitionResolutionCache()
  })

  it('finds a production class used by a same-package test without an import or workspace search', async () => {
    const result = await resolveHelper(fixtureFiles())

    expect(result.definitions).toEqual([`${MAIN_FILE}:3`])
    expect(result.hover).toBe(`${MAIN_FILE}:3`)
    expect(result.docComment).toBe('Shared helper for app tests.')
  })

  it('uses the test-root copy of a same-name class and skips the main-root fallback', async () => {
    const result = await resolveHelper({
      ...fixtureFiles(),
      [`/repo/${TEST_HELPER}`]: helperSource('com.acme.app', 'Test double.')
    })

    expect(result.definitions).toEqual([`${TEST_HELPER}:3`])
    expect(result.hover).toBe(`${TEST_HELPER}:3`)
  })

  it('hovers the main-root copy when the test-root copy declares another package', async () => {
    const result = await resolveHelper({
      ...fixtureFiles(),
      [`/repo/${TEST_HELPER}`]: helperSource('com.acme.other', 'Misplaced.')
    })

    expect(result.definitions).toEqual([`${MAIN_FILE}:3`])
    expect(result.hover).toBe(`${MAIN_FILE}:3`)
  })

  it('resolves a same-package class when a long comment header precedes the package declaration', async () => {
    const header = `/*\n${' * license line\n'.repeat(400)} */\n`
    const result = await resolveHelper({
      ...fixtureFiles(),
      [`/repo/${TEST_FILE}`]: `${header}${TEST_SOURCE}`
    })

    expect(result.definitions).toEqual([`${MAIN_FILE}:3`])
    expect(result.hover).toBe(`${MAIN_FILE}:3`)
  })

  it('keeps the hover doc when the sibling definition file has a long comment header', async () => {
    const header = `/*\n${' * Licensed under the Apache License, Version 2.0.\n'.repeat(120)} */\n`
    const result = await resolveHelper({
      ...fixtureFiles(),
      [`/repo/${MAIN_FILE}`]: `${header}${helperSource('com.acme.app', 'Licensed.')}`
    })
    const helperLine = header.split('\n').length + 2

    expect(result.definitions).toEqual([`${MAIN_FILE}:${helperLine}`])
    expect(result.hover).toBe(`${MAIN_FILE}:${helperLine}`)
    expect(result.docComment).toBe('Licensed.')
  })

  it('leaves a method name that only a main-root file declares to workspace search', async () => {
    const repoTest = `${TEST_DIR}/RepositoryTest.java`
    const source = 'package com.acme.app;\nclass RepositoryTest { void run() { save(); } }\n'
    const mainRepository = `/repo/${MAIN_DIR}/Repository.java`
    const host = {
      ...createHost({
        [`/repo/${repoTest}`]: source,
        [mainRepository]: 'package com.acme.app;\nclass Repository {\n  void save() {}\n}\n'
      }),
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    }
    const readFile = vi.spyOn(host, 'readFile')
    const lineText = 'class RepositoryTest { void run() { save(); } }'

    await resolveSymbolDefinitions(lookup(repoTest, source, lineText, 'save'), host)

    expect(host.searchFiles).toHaveBeenCalled()
    expect(readFile).not.toHaveBeenCalledWith(mainRepository)
  })

  it('caches a missing main-root companion directory but retries a failed test directory', async () => {
    const listed: string[] = []
    const listDir = async (dirPath: string) => {
      listed.push(dirPath)
      throw new Error('ENOENT')
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await listJavaPackageSiblingFiles('/repo', TEST_FILE, 'Helper', listDir)).toEqual([])
      expect(await findJavaMainSourceTypeFile('/repo', TEST_FILE, 'Helper', listDir)).toBeNull()
    }
    expect(listed).toEqual([`/repo/${TEST_DIR}`, `/repo/${MAIN_DIR}`, `/repo/${TEST_DIR}`])

    // The companion miss must not become an empty listing for files inside the main directory.
    expect(await listJavaPackageSiblingFiles('/repo', MAIN_FILE, 'Helper', listDir)).toEqual([])
    expect(listed.at(-1)).toBe(`/repo/${MAIN_DIR}`)
  })
})
