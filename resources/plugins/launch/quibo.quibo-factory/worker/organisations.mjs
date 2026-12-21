const ACTIVE_KEY = 'activeOrganisation'

async function setting(orca, key) {
  return String((await orca.settings.get(key)) ?? '').trim()
}

function hostOf(url) {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

function parse(text) {
  let entries
  try {
    entries = JSON.parse(text)
  } catch {
    return []
  }
  const byName = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    const engineUrl = String(entry?.engineUrl ?? '').trim()
    const name = String(entry?.name ?? '').trim() || hostOf(engineUrl)
    if (engineUrl && !byName.has(name)) {
      const engineTokenFile = String(entry.engineTokenFile ?? '').trim()
      const maxConcurrent = Number.isInteger(entry.maxConcurrent) && entry.maxConcurrent > 0
      byName.set(name, {
        name,
        engineUrl,
        engineTokenFile,
        ...(maxConcurrent ? { maxConcurrent: entry.maxConcurrent } : {})
      })
    }
  }
  return [...byName.values()]
}

/** The single-engine settings from before saved organisations. */
async function single(orca) {
  const engineUrl = await setting(orca, 'engineUrl')
  const engineTokenFile = await setting(orca, 'engineTokenFile')
  return engineUrl ? { name: hostOf(engineUrl), engineUrl, engineTokenFile } : null
}

/**
 * The saved orgs; the single-engine settings stay one of them until a saved entry has their URL.
 * @param {import('orca/worker').OrcaWorker} orca
 */
export async function listOrganisations(orca) {
  const saved = parse(await setting(orca, 'organisations'))
  const legacy = await single(orca)
  return legacy && !saved.some((entry) => entry.engineUrl === legacy.engineUrl)
    ? [legacy, ...saved]
    : saved
}

/** Null when no org is configured. */
export async function activeOrganisation(orca) {
  const all = await listOrganisations(orca)
  const name = await orca.storage?.get(ACTIVE_KEY)
  return all.find((entry) => entry.name === name) ?? all[0] ?? null
}

export async function selectOrganisation(orca, name) {
  if (!(await listOrganisations(orca)).some((entry) => entry.name === name)) {
    return false
  }
  await orca.storage.set(ACTIVE_KEY, name)
  return true
}

/** Copies a complete single-engine config into the saved list once; the old settings are kept. */
export async function migrateOrganisations(orca) {
  if (await setting(orca, 'organisations')) {
    return
  }
  const legacy = await single(orca)
  if (legacy?.engineTokenFile) {
    await orca.settings.set('organisations', JSON.stringify([legacy], null, 2))
  }
}
