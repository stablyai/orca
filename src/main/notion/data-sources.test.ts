import { describe, expect, it } from 'vitest'
import { getDataSourceSchema, parseNotionDataSourceSchema } from './data-sources'

describe('notion data source schema', () => {
  it('maps status groups to task buckets', () => {
    const schema = parseNotionDataSourceSchema({
      State: {
        id: 'st',
        name: 'State',
        type: 'status',
        status: {
          options: [
            { id: 'a', name: 'Backlog' },
            { id: 'b', name: 'Doing' },
            { id: 'c', name: 'Shipped' }
          ],
          groups: [
            { name: 'To-do', option_ids: ['a'] },
            { name: 'In progress', option_ids: ['b'] },
            { name: 'Complete', option_ids: ['c'] }
          ]
        }
      }
    })
    expect(schema.statusProperties[0].options.map((option) => option.suggestedBucket)).toEqual([
      'todo',
      'in_progress',
      'done'
    ])
  })

  it('rejects an id that would escape the request path', async () => {
    await expect(getDataSourceSchema('../users/me')).resolves.toMatchObject({ ok: false })
  })
})
