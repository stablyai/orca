import type { RefObject } from 'react'
import type { Components } from 'react-markdown'
import { cn } from '@/lib/class-names'
import {
  MarkdownDiffBlock,
  MarkdownDiffChangeMarker,
  MarkdownDiffEmptyPane,
  MarkdownDiffFrontMatterCard
} from './markdown-diff-blocks'
import type { MarkdownDiffDocument } from './markdown-diff-model'

type ReadyDiffDocument = Extract<MarkdownDiffDocument, { ok: true }>

export function MarkdownDiffIntrinsicBody({
  diffDoc,
  components,
  themeClass,
  fontSizeStyle,
  containerRef,
  activeRowId = null
}: {
  diffDoc: ReadyDiffDocument
  components: Components
  themeClass: string
  fontSizeStyle: { fontSize: string }
  containerRef?: RefObject<HTMLDivElement | null>
  activeRowId?: string | null
}): React.JSX.Element {
  return (
    <div
      ref={containerRef}
      className={cn('markdown-diff-intrinsic-grid', themeClass)}
      style={fontSizeStyle}
      translate="no"
    >
      {diffDoc.frontMatter ? (
        <div className="markdown-diff-aligned-row grid grid-cols-2">
          <div className="markdown-diff-aligned-cell border-r border-border">
            {diffDoc.frontMatter.original !== null ? (
              <div className="markdown-body">
                <MarkdownDiffFrontMatterCard
                  frontMatter={diffDoc.frontMatter}
                  side="original"
                  active={activeRowId === 'md-diff-frontmatter'}
                />
              </div>
            ) : (
              <div className="markdown-diff-empty-slot" aria-hidden="true" />
            )}
          </div>
          <div className="markdown-diff-aligned-cell">
            {diffDoc.frontMatter.modified !== null ? (
              <div className="markdown-body">
                <MarkdownDiffFrontMatterCard
                  frontMatter={diffDoc.frontMatter}
                  side="modified"
                  active={activeRowId === 'md-diff-frontmatter'}
                />
              </div>
            ) : (
              <div className="markdown-diff-empty-slot" aria-hidden="true" />
            )}
          </div>
        </div>
      ) : null}

      {diffDoc.rows.length === 0 && !diffDoc.frontMatter ? (
        <div className="grid grid-cols-2">
          <div className="border-r border-border">
            <MarkdownDiffEmptyPane side="original" otherSideHasContent={false} />
          </div>
          <div>
            <MarkdownDiffEmptyPane side="modified" otherSideHasContent={false} />
          </div>
        </div>
      ) : (
        diffDoc.rows.map((row) => (
          <div key={row.id} className="markdown-diff-aligned-row grid grid-cols-2">
            <div className="markdown-diff-aligned-cell min-w-0 border-r border-border">
              {row.left ? (
                <div className="markdown-body">
                  <MarkdownDiffBlock
                    rowId={row.id}
                    side="original"
                    kind={row.kind}
                    block={row.left}
                    components={components}
                    active={activeRowId === row.id}
                  />
                </div>
              ) : (
                <div className="markdown-diff-empty-slot" aria-hidden="true" />
              )}
            </div>
            <div className="markdown-diff-aligned-cell min-w-0">
              {row.right ? (
                <div className="markdown-body">
                  <MarkdownDiffBlock
                    rowId={row.id}
                    side="modified"
                    kind={row.kind}
                    block={row.right}
                    components={components}
                    active={activeRowId === row.id}
                  />
                </div>
              ) : (
                <div className="markdown-diff-empty-slot" aria-hidden="true" />
              )}
            </div>
          </div>
        ))
      )}
    </div>
  )
}

export function MarkdownDiffSplitBody({
  diffDoc,
  components,
  themeClass,
  fontSizeStyle,
  leftPaneRef,
  rightPaneRef,
  activeRowId
}: {
  diffDoc: ReadyDiffDocument
  components: Components
  themeClass: string
  fontSizeStyle: { fontSize: string }
  leftPaneRef: RefObject<HTMLDivElement | null>
  rightPaneRef: RefObject<HTMLDivElement | null>
  activeRowId: string | null
}): React.JSX.Element {
  return (
    <div className="grid min-h-0 flex-1 grid-cols-2">
      <div
        ref={leftPaneRef}
        data-markdown-diff-pane="original"
        style={fontSizeStyle}
        className={cn(
          'markdown-preview markdown-diff-pane h-full min-h-0 overflow-auto border-r border-border scrollbar-editor',
          themeClass
        )}
      >
        <div className="markdown-body" translate="no">
          {diffDoc.frontMatter ? (
            <MarkdownDiffFrontMatterCard
              frontMatter={diffDoc.frontMatter}
              side="original"
              active={activeRowId === 'md-diff-frontmatter'}
            />
          ) : null}
          {!diffDoc.hasOriginalContent ? (
            <MarkdownDiffEmptyPane
              side="original"
              otherSideHasContent={diffDoc.hasModifiedContent}
            />
          ) : (
            diffDoc.rows.map((row) =>
              row.left ? (
                <MarkdownDiffBlock
                  key={row.id}
                  rowId={row.id}
                  side="original"
                  kind={row.kind}
                  block={row.left}
                  components={components}
                  active={activeRowId === row.id}
                />
              ) : (
                <MarkdownDiffChangeMarker
                  key={row.id}
                  rowId={row.id}
                  side="original"
                  kind="added"
                  active={activeRowId === row.id}
                />
              )
            )
          )}
        </div>
      </div>

      <div
        ref={rightPaneRef}
        data-markdown-diff-pane="modified"
        style={fontSizeStyle}
        className={cn(
          'markdown-preview markdown-diff-pane h-full min-h-0 overflow-auto scrollbar-editor',
          themeClass
        )}
      >
        <div className="markdown-body" translate="no">
          {diffDoc.frontMatter ? (
            <MarkdownDiffFrontMatterCard
              frontMatter={diffDoc.frontMatter}
              side="modified"
              active={activeRowId === 'md-diff-frontmatter'}
            />
          ) : null}
          {!diffDoc.hasModifiedContent ? (
            <MarkdownDiffEmptyPane
              side="modified"
              otherSideHasContent={diffDoc.hasOriginalContent}
            />
          ) : (
            diffDoc.rows.map((row) =>
              row.right ? (
                <MarkdownDiffBlock
                  key={row.id}
                  rowId={row.id}
                  side="modified"
                  kind={row.kind}
                  block={row.right}
                  components={components}
                  active={activeRowId === row.id}
                />
              ) : (
                <MarkdownDiffChangeMarker
                  key={row.id}
                  rowId={row.id}
                  side="modified"
                  kind="removed"
                  active={activeRowId === row.id}
                />
              )
            )
          )}
        </div>
      </div>
    </div>
  )
}
