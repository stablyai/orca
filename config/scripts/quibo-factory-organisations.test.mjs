import { describe, expect, it } from 'vitest'
import {
  activeOrganisation,
  listOrganisations,
  migrateOrganisations
} from '../../resources/plugins/launch/quibo.quibo-factory/worker/organisations.mjs'

function fakeOrca(settings) {
  return {
    settings: {
      get: async (key) => settings[key],
      set: async (key, value) => {
        settings[key] = value
      }
    }
  }
}

const single = { engineUrl: 'http://127.0.0.1:7741', engineTokenFile: '/tmp/token' }
const migrated = {
  name: '127.0.0.1:7741',
  engineUrl: 'http://127.0.0.1:7741',
  engineTokenFile: '/tmp/token'
}

describe('saved organisations', () => {
  it('copies the single-engine settings into the list and keeps them', async () => {
    const settings = { ...single }
    const orca = fakeOrca(settings)
    await migrateOrganisations(orca)
    await migrateOrganisations(orca)
    expect(JSON.parse(settings.organisations)).toEqual([migrated])
    expect(settings).toMatchObject(single)
    expect(await activeOrganisation(orca)).toEqual(migrated)
  })

  it('keeps the single engine when the saved list does not have it', async () => {
    const other = { name: 'Other', engineUrl: 'http://10.0.0.2:7741', engineTokenFile: '/tmp/b' }
    for (const organisations of ['not json', JSON.stringify([other])]) {
      const orca = fakeOrca({ ...single, organisations })
      await migrateOrganisations(orca)
      expect((await listOrganisations(orca))[0]).toEqual(migrated)
    }
  })
})
