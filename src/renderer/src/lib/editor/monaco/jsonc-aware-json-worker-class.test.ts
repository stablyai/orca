import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { describe, expect, it } from 'vitest'
import {
  diffEditorFileId,
  ownedEditorFileId
} from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import {
  getDiffViewerModelKey,
  getDiffViewerMonacoModelPaths
} from '@/components/editor/diff/monaco-view/diff-monaco-model-disposal'
import { JsoncAwareJSONWorker } from './jsonc-aware-json-worker-class'

const TEXT = '{\n  // comment\n  "a": 1,\n}\n'
const TRAILING_COMMA = 519
const COMMENT_NOT_PERMITTED = 521
const REPO = '26b2614a::/home/me/repo'
const JSONC_REPO = '26b2614a::/home/me/project.jsonc'
const COMPARE_VERSION = 'a1b2:c3d4:no-merge-base'

function monacoUri(path: string): string {
  return URI.parse(path).toString()
}

// ChangesModeView: the tab's file id owns the models, keyed per view-state scope.
function changesModeUri(fileId: string): string {
  return monacoUri(
    getDiffViewerMonacoModelPaths({
      modelKey: getDiffViewerModelKey(fileId, 'tab-1'),
      modelOwnerKey: fileId,
      generationSuffix: ''
    }).modifiedModelPath
  )
}

// ExternalFileChangeCompareDialog
function compareWithDiskUri(fileId: string): string {
  return monacoUri(
    getDiffViewerMonacoModelPaths({
      modelKey: `external-change-compare:${fileId}`,
      generationSuffix: ''
    }).modifiedModelPath
  )
}

async function syntaxDiagnostics(
  uri: string
): Promise<[code: number | string | undefined, severity: number | undefined][]> {
  const worker = new JsoncAwareJSONWorker(
    { getMirrorModels: () => [{ uri: { toString: () => uri }, version: 1, getValue: () => TEXT }] },
    {
      languageId: 'json',
      enableSchemaRequest: false,
      languageSettings: { comments: 'error', trailingCommas: 'error' }
    }
  )
  const diagnostics = await worker.doValidation(uri)
  return diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity])
}

describe('JsoncAwareJSONWorker', () => {
  it.each([
    'file:///repo/wrangler.JSONC',
    'vscode-remote://0123456789abcdef/home/me/tsconfig.json',
    'file:///c%3A/repo/jsconfig.base.json',
    'file:///repo/tsconfig-build.json',
    'file:///repo/.vscode/settings.json',
    'file:///repo/.devcontainer/devcontainer.json',
    'file:///repo/.devcontainer.json',
    'file:///repo/.eslintrc.json',
    'file:///repo/.eslintrc',
    'file:///repo/.babelrc',
    'file:///repo/babel.config.json',
    'file:///repo/.jshintrc',
    'file:///repo/typedoc.json',
    'diff-section:26b2614a%3A%3A/home/me/repo%3Aunstaged%3Aapps/web/tsconfig.json%3A0%3Amodified',
    changesModeUri(diffEditorFileId(REPO, 'unstaged', '.vscode/settings.json', null)),
    changesModeUri(diffEditorFileId(REPO, 'unstaged', 'apps/web/tsconfig.json', 'build-host')),
    changesModeUri(ownedEditorFileId('/home/me/repo/tsconfig.json', REPO, 'build-host')),
    changesModeUri('/home/me/repo/tsconfig.json'),
    changesModeUri(`${REPO}::diff::branch::main::${COMPARE_VERSION}::apps/web/tsconfig.json`),
    changesModeUri(
      `${REPO}::diff::branch::main::${COMPARE_VERSION}::.vscode/settings.json::owner::env-1`
    ),
    changesModeUri(`${REPO}::diff::commit::a1b2:c3d4::tsconfig.json`),
    compareWithDiskUri(ownedEditorFileId('/home/me/repo/.vscode/launch.json', REPO, null)),
    compareWithDiskUri('C:\\Users\\me\\repo\\tsconfig.json')
  ])('ignores comments and warns on trailing commas in %s', async (uri) => {
    expect(await syntaxDiagnostics(uri)).toEqual([[TRAILING_COMMA, 2]])
  })

  it.each([
    'file:///repo/package.json',
    'file:///repo/mytsconfig.json',
    'file:///repo/a.jsonc.json',
    'file:///repo/.claude/settings.json',
    'file:///repo/keybindings.json',
    'diff-section:26b2614a%3A%3A/home/me/project.jsonc%3Aunstaged%3Apackage.json%3A0%3Amodified',
    changesModeUri(diffEditorFileId(JSONC_REPO, 'unstaged', 'package.json', null)),
    changesModeUri(diffEditorFileId(JSONC_REPO, 'unstaged', 'package.json', 'build-host')),
    changesModeUri(
      ownedEditorFileId('/home/me/project.jsonc/package.json', JSONC_REPO, 'build-host')
    ),
    changesModeUri(`${REPO}::diff::branch::feature/config.jsonc::${COMPARE_VERSION}::package.json`),
    changesModeUri(
      `${REPO}::diff::branch::origin/tsconfig.json::${COMPARE_VERSION}::package.json::owner::ssh%3Abox`
    ),
    compareWithDiskUri(ownedEditorFileId('/home/me/project.jsonc/package.json', JSONC_REPO, null))
  ])('keeps strict JSON errors in %s', async (uri) => {
    expect(await syntaxDiagnostics(uri)).toEqual([
      [TRAILING_COMMA, 1],
      [COMMENT_NOT_PERMITTED, 1]
    ])
  })
})
