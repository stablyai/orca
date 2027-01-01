// `orca docs read|create|append|replace|comment`. Edits name exact text, never positions: Orca
// finds the text in a fresh read and refuses an edit whose text isn't there exactly once (unless
// --all). With --suggest, edits land as suggestions the doc's owner accepts or rejects in Docs.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { DocsReadView, DocsWriteView } from '#shared/google/google-files-types'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { pageOfText } from '#shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from '../google-api-client'
import { appendRequests } from './google-docs-markdown'
import { createDocReplacementPreview } from './google-docs-replacement-preview'
import { commentsInBudget, openComments } from './google-docs-comments'
import {
  bodyCommentTexts,
  documentTexts,
  DocumentSchema,
  findQuote,
  flatTabs,
  renderDocument,
  unescapeCellPipes,
  VERTICAL_TAB,
  type GoogleDocument
} from './google-docs-text'
import {
  allDrives,
  DOC_TYPE,
  DRIVE,
  DRIVE_UPLOAD,
  DriveFileSchema,
  multipart,
  requireDriveId,
  resolveFolder
} from '../google-drive-files'

const DOCS = 'https://docs.googleapis.com/v1/documents'

const docLink = (id: string) => `https://docs.google.com/document/d/${id}/edit`

async function getDocument(api: GoogleApi, ref: string): Promise<GoogleDocument> {
  const id = requireDriveId(ref, 'doc')
  const url = new URL(`${DOCS}/${encodeURIComponent(id)}`)
  url.searchParams.set('includeTabsContent', 'true')
  url.searchParams.set('suggestionsViewMode', 'SUGGESTIONS_INLINE')
  const doc = await api.find('docs', url.toString(), parseGoogleJson(DocumentSchema))
  if (!doc) {
    throw new GoogleToolError(`No doc ${id} that ${api.email} can see.`)
  }
  return doc
}

export async function readDoc(
  api: GoogleApi,
  args: { ref: string; offset?: number }
): Promise<DocsReadView> {
  const doc = await getDocument(api, args.ref)
  const laterPage = (args.offset ?? 0) > 0
  // Later pages show no comments, so one comment page is enough for their count.
  const [rendered, { comments, more }] = await Promise.all([
    Promise.resolve(renderDocument(doc)),
    openComments(api, doc.documentId, laterPage ? 1 : undefined)
  ])
  const page = pageOfText(rendered.text, args.offset)
  return {
    account: api.email,
    id: doc.documentId,
    title: doc.title,
    link: docLink(doc.documentId),
    text: page.text,
    ...(page.nextOffset !== undefined || laterPage
      ? {
          part: {
            from: page.from,
            to: page.nextOffset ?? page.total,
            of: page.total
          }
        }
      : {}),
    ...(page.nextOffset !== undefined ? { nextOffset: page.nextOffset } : {}),
    suggestions: rendered.suggestions,
    // Later pages repeat no comments: the first page already showed what fits.
    comments: laterPage ? [] : commentsInBudget(comments),
    openComments: comments.length,
    ...(more ? { moreComments: true } : {})
  }
}

/** A new doc from Markdown, through Drive's own Markdown import. */
export async function createDoc(
  api: GoogleApi,
  args: { title: string; markdown: string; folder?: string; askedBy?: string | null }
): Promise<DocsWriteView> {
  const folder = args.folder ? await resolveFolder(api, args.folder) : undefined
  const url = allDrives(new URL(`${DRIVE_UPLOAD}/files`))
  url.searchParams.set('uploadType', 'multipart')
  url.searchParams.set('fields', 'id,name,mimeType,webViewLink')
  const file = await api.send(
    'drive',
    {
      method: 'POST',
      url: url.toString(),
      raw: multipart(
        {
          name: args.title,
          mimeType: DOC_TYPE,
          ...(folder ? { parents: [folder.id] } : {}),
          ...(args.askedBy ? { description: args.askedBy } : {})
        },
        { body: Buffer.from(args.markdown, 'utf8'), contentType: 'text/markdown' }
      )
    },
    parseGoogleJson(DriveFileSchema)
  )
  return {
    account: api.email,
    id: file.id,
    title: file.name,
    link: file.webViewLink ?? docLink(file.id),
    done: 'Created',
    ...(folder ? { folder } : {})
  }
}

const BatchSchema = lazyZodSchema(() =>
  z.object({
    replies: z
      .array(
        z.object({
          replaceAllText: z.object({ occurrencesChanged: z.number().optional() }).optional()
        })
      )
      .default([]),
    // A comment request answers 200 even when Google didn't keep the comment; this says which.
    commentUpdateState: z.string().optional()
  })
)

async function batchUpdate(
  api: GoogleApi,
  doc: GoogleDocument,
  requests: unknown[],
  suggest = false
) {
  return api.send(
    'docs',
    {
      method: 'POST',
      url: `${DOCS}/${encodeURIComponent(doc.documentId)}:batchUpdate`,
      json: {
        requests,
        ...(doc.revisionId || suggest
          ? {
              writeControl: {
                ...(doc.revisionId ? { requiredRevisionId: doc.revisionId } : {}),
                ...(suggest ? { writeMode: 'SUGGEST' } : {})
              }
            }
          : {})
      }
    },
    parseGoogleJson(BatchSchema)
  )
}

function linkedTabIdOf(ref: string): string | undefined {
  const linkedTab = URL.parse(ref.trim().replace(/[\t\r\n].*/s, ''))?.searchParams.get('tab')
  // Like driveIdOf, stops at the end of an id pasted with the text after it.
  return /^[\w-]+(?:\.[\w-]+)*/.exec(linkedTab ?? '')?.[0]
}

function requireLinkedTab(doc: GoogleDocument, linkedTabId: string | undefined): void {
  if (linkedTabId && !flatTabs(doc).some((entry) => entry.tabProperties?.tabId === linkedTabId)) {
    throw new GoogleToolError(`No tab ${linkedTabId} in this doc.`)
  }
}

/** Markdown added at the end of the linked tab, or the first tab for a document reference. */
export async function appendDoc(
  api: GoogleApi,
  args: { ref: string; markdown: string }
): Promise<DocsWriteView> {
  const linkedTabId = linkedTabIdOf(args.ref)
  const doc = await getDocument(api, args.ref)
  const tab = linkedTabId
    ? flatTabs(doc).find((entry) => entry.tabProperties?.tabId === linkedTabId)
    : doc.tabs[0]
  const content = (tab ? tab.documentTab?.body : doc.body)?.content ?? []
  const last = content.at(-1)
  // The body always ends with a newline; new text goes just before it.
  const endIndex = last?.endIndex ?? 2
  const hasContent = (last?.paragraph?.elements ?? []).some(
    (part) => !part.textRun || (part.textRun.content ?? '').trim().length > 0
  )
  // An unknown linked tab is still sent, so Google refuses it instead of the first tab taking the text.
  const tabId = linkedTabId ?? tab?.tabProperties?.tabId
  const appended = await appendRequests(args.markdown, endIndex - 1, hasContent)
  const requests = appended.map((request) => withTab(request, tabId))
  if (requests.length === 0) {
    throw new GoogleToolError(
      'That Markdown has no text to add. Give text with --body or --body-file.'
    )
  }
  await batchUpdate(api, doc, requests)
  return written(api, doc, 'Added to the end')
}

/** Every range and location in a request, pointed at one tab. */
function withTab(request: unknown, tabId: string | undefined): unknown {
  if (!tabId || typeof request !== 'object' || request === null) {
    return request
  }
  return Object.fromEntries(
    Object.entries(request).map(([key, value]) =>
      (key === 'range' || key === 'location') && typeof value === 'object' && value !== null
        ? [key, { ...value, tabId }]
        : [key, typeof value === 'object' ? withTab(value, tabId) : value]
    )
  )
}

export type ReplacePair = { old: string; new: string }

/** Exact find-and-replace in one atomic edit, after checking every old text matches as asked. */
export async function replaceInDoc(
  api: GoogleApi,
  args: { ref: string; pairs: ReplacePair[]; suggest?: boolean; all?: boolean; matchCase?: boolean }
): Promise<DocsWriteView> {
  const linkedTabId = linkedTabIdOf(args.ref)
  const doc = await getDocument(api, args.ref)
  requireLinkedTab(doc, linkedTabId)
  const scope = linkedTabId ? 'the tab' : 'the doc'
  const matchCase = args.matchCase === true
  const preview = await createDocReplacementPreview(documentTexts(doc, linkedTabId), matchCase)
  const problems: string[] = []
  const requests = []
  for (const [index, pair] of args.pairs.entries()) {
    const label =
      args.pairs.length > 1 ? `Pair ${index + 1} ("${short(pair.old)}")` : `"${short(pair.old)}"`
    const spansBreak = `${label} spans a line break; replace one paragraph at a time.`
    if (pair.old.includes('\n') || pair.old.includes(VERTICAL_TAB)) {
      problems.push(spansBreak)
      continue
    }
    const notInDoc = `${label} isn't in ${scope}. Copy it exactly from \`orca docs read\`.`
    let target = pair
    let match = await preview.find(pair.old)
    if (match.count === 0 && pair.old.includes('\\|')) {
      const cellPair = { old: unescapeCellPipes(pair.old), new: unescapeCellPipes(pair.new) }
      const cellMatch = await preview.find(cellPair.old)
      // Google replaces every match, so this form must occur only where `docs read` escapes it.
      if (cellMatch.count > 0 && cellMatch.found.every(({ text }) => text.inCell)) {
        target = cellPair
        match = cellMatch
      }
    }
    const { count, found } = match
    const breaks = await preview.spansBreak(target.old)
    if (breaks && (count === 0 || !args.all)) {
      problems.push(spansBreak)
    } else if (count === 0) {
      problems.push(notInDoc)
    } else if (count > 1 && !args.all) {
      problems.push(
        `${label} is in ${scope} ${count} times. Quote more of the text around it, or pass --all.`
      )
    } else if (
      // Suggest mode: how Google matches later pairs against pending suggestions is unverified.
      !args.suggest &&
      index < args.pairs.length - 1 &&
      !(await preview.replace(found, target.new))
    ) {
      // Later pairs can't be checked without this one.
      problems.push(
        `${label} makes ${scope} too large to check the later pairs. Use fewer pairs or shorter text.`
      )
      break
    }
    requests.push({
      replaceAllText: {
        containsText: { text: target.old, matchCase },
        replaceText: target.new,
        ...(linkedTabId ? { tabsCriteria: { tabIds: [linkedTabId] } } : {})
      }
    })
  }
  if (problems.length > 0) {
    throw new GoogleToolError(`Nothing changed. ${problems.join(' ')}`)
  }
  const answer = await batchUpdate(api, doc, requests, args.suggest === true)
  const changed = answer.replies.reduce(
    (sum, reply) => sum + (reply.replaceAllText?.occurrencesChanged ?? 0),
    0
  )
  return written(
    api,
    doc,
    `${args.suggest ? 'Suggested' : 'Made'} ${changed} change${changed === 1 ? '' : 's'}${args.suggest ? '; the owner accepts or rejects them in Docs' : ''}`
  )
}

/** A comment on the doc, anchored to the quoted text when `on` is given. */
export async function commentOnDoc(
  api: GoogleApi,
  args: { ref: string; text: string; on?: string }
): Promise<DocsWriteView> {
  const linkedTabId = linkedTabIdOf(args.ref)
  const doc = await getDocument(api, args.ref)
  if (!args.on) {
    const url = allDrives(new URL(`${DRIVE}/files/${encodeURIComponent(doc.documentId)}/comments`))
    url.searchParams.set('fields', 'id')
    await api.send(
      'drive',
      { method: 'POST', url: url.toString(), json: { content: args.text } },
      parseGoogleJson(z.object({ id: z.string() }))
    )
    return written(api, doc, 'Commented on the doc')
  }
  requireLinkedTab(doc, linkedTabId)
  const scope = linkedTabId ? 'the tab' : 'the doc'
  const found = findQuote(bodyCommentTexts(doc, linkedTabId), args.on)
  const [only] = found
  if (!only || found.length > 1) {
    throw new GoogleToolError(
      found.length === 0
        ? `"${short(args.on)}" isn't in ${scope}. Copy it exactly from \`orca docs read\`.`
        : `"${short(args.on)}" is in ${scope} ${found.length} times. Quote more of the text around it.`
    )
  }
  const startIndex = only.text.at[only.start] ?? 0
  const endIndex = (only.text.at[only.end - 1] ?? startIndex) + 1
  const answer = await batchUpdate(api, doc, [
    {
      insertComment: {
        content: args.text,
        range: { startIndex, endIndex, ...(only.text.tabId ? { tabId: only.text.tabId } : {}) }
      }
    }
  ])
  if (answer.commentUpdateState !== 'ALL_SAVED') {
    throw new GoogleToolError(
      `Google didn't save the comment (${answer.commentUpdateState ?? 'no answer'}). Try again.`
    )
  }
  return written(api, doc, 'Commented on the quoted text')
}

const short = (text: string) => sliceAtCodeUnitLimit(text.replace(/\s+/g, ' '), 60)

const written = (api: GoogleApi, doc: GoogleDocument, done: string): DocsWriteView => ({
  account: api.email,
  id: doc.documentId,
  title: doc.title,
  link: docLink(doc.documentId),
  done
})
