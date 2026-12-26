import { describe, expect, it } from 'vitest'
import { agentPickerModelFromCatalogModel } from './agent-launch-picker-catalog'

describe('agentPickerModelFromCatalogModel', () => {
  it('keeps models hidden when the host marks them outside its configured scope', () => {
    expect(
      agentPickerModelFromCatalogModel({
        id: 'provider/model',
        label: 'Model',
        hidden: true,
        options: []
      })
    ).toMatchObject({ id: 'provider/model', hidden: true })
  })
})
