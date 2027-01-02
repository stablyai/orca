import type * as Monaco from 'monaco-editor'
import { FileReferencesRenderer as MonacoFileReferencesRenderer } from 'monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/peek/referencesTree.js'
import {
  getNavigationModelContext,
  getPendingCrossFileTarget
} from '../navigation/monaco-navigation-context'

type LabelService = {
  getUriBasenameLabel: (uri: Monaco.Uri) => string
  getUriLabel: (uri: Monaco.Uri, options?: { relative?: boolean }) => string
}

type FileTemplate = { _labelService?: LabelService }

type FileReferencesRendererConstructor = {
  prototype: {
    renderElement?: (
      node: { element: { uri: Monaco.Uri } },
      index: number,
      template: FileTemplate
    ) => void
    __orcaPeekFilePathsInstalled?: true
  }
}

function worktreeRelativeDirectory(uri: Monaco.Uri): string | null {
  const key = uri.toString()
  const relativePath =
    getPendingCrossFileTarget(key)?.relativePath ?? getNavigationModelContext(key)?.relativePath
  if (!relativePath) {
    return null
  }
  const segments = relativePath.split(/[\\/]/)
  return segments.slice(0, -1).join('/')
}

/** Standalone Monaco ignores `relative`, so every peek result starts with the same absolute path. */
export function installMonacoPeekFilePaths(
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco doesn't type this class; the function check below covers a changed shape.
  fileRenderer: FileReferencesRendererConstructor = MonacoFileReferencesRenderer as unknown as FileReferencesRendererConstructor
): void {
  const prototype = fileRenderer.prototype
  const originalRenderElement = prototype.renderElement
  // Private Monaco members can disappear on upgrade; keep absolute paths if patching is unsupported.
  if (prototype.__orcaPeekFilePathsInstalled || typeof originalRenderElement !== 'function') {
    return
  }

  prototype.renderElement = function renderElementWithRelativePath(node, index, template): void {
    const labels = template._labelService
    const directory = labels ? worktreeRelativeDirectory(node.element.uri) : null
    if (!labels || directory === null) {
      originalRenderElement.call(this, node, index, template)
      return
    }
    template._labelService = {
      getUriBasenameLabel: (uri) => labels.getUriBasenameLabel(uri),
      getUriLabel: (uri, options) =>
        options?.relative ? directory : labels.getUriLabel(uri, options)
    }
    try {
      originalRenderElement.call(this, node, index, template)
    } finally {
      template._labelService = labels
    }
  }
  prototype.__orcaPeekFilePathsInstalled = true
}
