import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { projectRelationsTableFixture } from '../../../../../shared/github/projects/project-relations.test-fixture'
import ProjectCell from './ProjectCell'

it('shows the milestone title in a Milestone column', () => {
  const row = projectRelationsTableFixture().rows[0]
  row.fieldValuesByFieldId.milestone = { kind: 'text', fieldId: 'milestone', text: 'v2' }
  const html = renderToStaticMarkup(
    <ProjectCell
      row={row}
      field={{ kind: 'field', id: 'milestone', name: 'Milestone', dataType: 'MILESTONE' }}
      editable
      sourceTarget={{ kind: 'local' }}
    />
  )
  expect(html.replace(/<[^>]*>/g, '')).toBe('v2')
})
