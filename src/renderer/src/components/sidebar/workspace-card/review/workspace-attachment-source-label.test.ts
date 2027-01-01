import { expect, it } from 'vitest'
import { parseWorkspaceReferenceUrl } from '#shared/workspace-attachments/workspace-reference-identity'
import { workspaceAttachmentReferenceLabel } from '#shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentSourceLabel } from './workspace-attachment-source-label'

it('distinguishes two plain links on the same tracker without repeating the host', () => {
  const links = [42, 43].map((id) =>
    parseWorkspaceReferenceUrl(`https://bugs.example.org/show_bug.cgi?id=${id}`)
  )
  expect(
    links.map((link) => [
      workspaceAttachmentReferenceLabel(link),
      getWorkspaceAttachmentSourceLabel(link)
    ])
  ).toEqual([
    ['bugs.example.org', '/show_bug.cgi?id=42'],
    ['bugs.example.org', '/show_bug.cgi?id=43']
  ])
})
