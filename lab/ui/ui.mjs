/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines, eslint/no-useless-escape, unicorn/prefer-array-find -- throwaway lab driver, never merged */
// UI actions, each through the visible controls. window.api is only used to read.
import { app, api, until, must, sleep, log, hx, hosts, HOME, rpc } from './lib.mjs'
const p = () => app.page
export const env = {}
export const id = (h) => env[h]
export async function cards() {
  for (const n of ['Got it', 'Skip']) {
    const b = p().getByRole('button', { name: n, exact: true }).first()
    if (await b.isVisible().catch(() => false)) {
      await b.click({ timeout: 2000 }).catch(() => {})
    }
  }
}
export async function clear() {
  for (let i = 0; i < 4; i++) {
    if (
      !(await p()
        .locator('[role=dialog]:visible, [role=menu]:visible, [role=alertdialog]:visible')
        .count())
    ) {
      break
    }
    await p().keyboard.press('Escape')
    await sleep(300)
  }
  const back = p().getByRole('button', { name: 'Back to app' })
  if (await back.isVisible().catch(() => false)) {
    await back.click()
  }
  await cards()
}
export async function openSettings(search) {
  if (
    !(await p()
      .locator('[data-settings-sidebar]')
      .isVisible()
      .catch(() => false))
  ) {
    await clear() // an intro dialog may have opened meanwhile
    await p()
      .getByRole('button', { name: /^(Settings|Account)$/ })
      .first()
      .click()
    const mi = p()
      .getByRole('menuitem', { name: /^Settings/ })
      .first()
    await Promise.race([
      p().locator('[data-settings-sidebar]').waitFor({ timeout: 5000 }),
      mi.waitFor({ timeout: 5000 }).then(() => mi.click())
    ]).catch(() => {})
    await p().locator('[data-settings-sidebar]').waitFor()
  }
  if (search) {
    await p()
      .locator('[data-settings-sidebar]')
      .getByRole('button', { name: search })
      .first()
      .click()
  }
}
export async function addProjectMenu() {
  await clear()
  await p()
    .locator('[data-sidebar-header-actions]')
    .getByRole('button', { name: 'Add project', exact: true })
    .click()
  await p().locator('[data-add-project-menu]').first().waitFor()
}
export async function addHost(h) {
  await addProjectMenu()
  await p()
    .getByRole('menuitem', { name: /^Project host/ })
    .click()
  await p()
    .getByRole('menuitem', { name: /Add remote host/ })
    .click()
  await p()
    .getByRole('menuitem', { name: /Add SSH host/ })
    .click()
  await p().locator('#add-ssh-host').waitFor()
  for (const [k, v] of [
    ['label', h],
    ['host', hosts[h]],
    ['username', 'tester'],
    ['port', '22'],
    ['identity-file', `${HOME}/key`]
  ]) {
    await p().locator(`#add-ssh-${k}`).fill(v)
  }
  await p().getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await until('target saved', async () => (await targets()).find((t) => t.label === h))
  await clear()
}
export const targets = async () => {
  const r = await api('window.api.ssh.listTargets()')
  return Array.isArray(r) ? r : r.targets
}
export const envs = async () => {
  const r = await api('window.api.runtimeEnvironments.list()')
  return Array.isArray(r) ? r : r.environments
}
export const card = (h) => p().locator(`[data-ssh-target-card][data-ssh-target-label="${h}"]`)
export async function hostsPage() {
  await openSettings(/Remote hosts/i)
  await p().locator('[data-ssh-target-card]').first().waitFor()
}
export async function connect(h, ms = 240000) {
  await hostsPage()
  const t = Date.now()
  await card(h).hover()
  await card(h).getByRole('button', { name: 'Connect', exact: true }).click()
  await until(`${h} connected`, async () => /Connected/.test(await card(h).innerText()), ms)
  const took = Date.now() - t
  const all = await envs()
  env[h] = (all.find((e) => JSON.stringify(e).includes(h === 'h1' ? 'h1' : 'h2')) ?? all.at(-1))?.id
  await clear()
  return took
}
export async function disconnect(h) {
  await hostsPage()
  await card(h).getByRole('button', { name: 'Disconnect', exact: true }).click()
  await until(`${h} disconnected`, async () => {
    const c = p()
      .getByRole('dialog')
      .getByRole('button', { name: /^Disconnect/ })
    if (await c.isVisible().catch(() => false)) {
      await c.click()
    }
    return (await card(h).getByRole('button', { name: 'Connect', exact: true }).count()) === 1
  })
  await clear()
}
export async function addProject(h, path, kind) {
  await addProjectMenu()
  await p()
    .getByRole('menuitem', { name: /^Project host/ })
    .click()
  const row = p()
    .getByRole('menuitem', { name: new RegExp(`^${h}`) })
    .first()
  await row.click()
  await sleep(500)
  if (
    !(await p()
      .getByRole('menuitem', { name: /Browse folder/ })
      .isVisible()
      .catch(() => false))
  ) {
    await p().keyboard.press('ArrowLeft')
  }
  must(
    new RegExp(h).test(
      await p()
        .getByRole('menuitem', { name: /^Project host/ })
        .getAttribute('aria-label')
    ),
    'the host was not selected'
  )
  await p()
    .getByRole('menuitem', { name: /Browse folder/ })
    .click()
  const field = p().locator('#server-project-path')
  await sleep(1000)
  if (!(await field.isVisible().catch(() => false))) {
    await p()
      .getByRole('dialog')
      .getByRole('button', { name: 'Cancel', exact: true })
      .last()
      .click()
  }
  await field.fill(path)
  await p()
    .getByRole('dialog')
    .getByRole('button', {
      name: kind === 'git' ? 'Add Git Project' : 'Open as Folder',
      exact: true
    })
    .click()
  await until(
    `${path} listed on the host`,
    async () => JSON.stringify(await rpc(id(h), 'repo.list')).includes(path),
    60000
  )
}
export const rows = () => p().locator('[role=option][data-worktree-id]')
export const row = (name) => rows().filter({ hasText: name }).first()
export async function openWorkspace(name) {
  await clear()
  await row(name).click()
  await until(
    `${name} active`,
    async () =>
      (await row(name).getAttribute('aria-current')) === 'page' ||
      (await row(name).getAttribute('aria-selected')) === 'true',
    10000
  )
}
export async function newWorkspace(project, name, button) {
  await clear()
  await p()
    .locator('[data-sidebar-header-actions]')
    .getByRole('button', { name: 'New workspace', exact: true })
    .click()
  const root = p().locator('[data-workspace-composer-root="true"]')
  await root.waitFor()
  const combo = root.getByRole('combobox', { name: 'Project' }).first()
  if (!(await combo.innerText()).includes(project)) {
    await combo.click()
    await p()
      .getByRole('option', { name: new RegExp(project) })
      .first()
      .click()
  }
  await root.locator('[data-workspace-name-input="true"]').fill(name)
  await root.getByRole('button', { name: button, exact: true }).click()
  await row(name).waitFor({ timeout: 90000 })
}
export const active = () =>
  p().locator('[data-testid="sortable-tab"][data-active="true"]:visible').first()
const pane = async () =>
  p()
    .locator(
      `.terminal-pane-root[data-terminal-tab-id="${await active().getAttribute('data-tab-id')}"]`
    )
    .first()
export const term = () => p().locator('.terminal-pane-root:visible .xterm:visible').first()
export async function newTerminal() {
  const n = await tabs().count()
  await p().keyboard.press('Control+t')
  await until('new terminal tab', async () => (await tabs().count()) > n)
  await term().waitFor()
  await sleep(1500)
}
export const tabs = () => p().locator('[data-testid="sortable-tab"]:visible')
export async function type(text, enter = true) {
  await (await pane()).locator('.xterm').first().click()
  await p().keyboard.type(text, { delay: 4 })
  if (enter) {
    await p().keyboard.press('Enter')
  }
}
/** The layer that the user sees: the copied frame while the app repaints behind it, else the terminal's rows. */
export const layers = async () =>
  (await pane()).evaluate((root) => {
    const screen = root.querySelector('.xterm-screen')
    const copy = root.querySelector('[data-terminal-replay-frame]')
    const text = (e) => (e?.innerText ?? '').replaceAll('\u00a0', ' ')
    const hidden = getComputedStyle(screen).opacity === '0'
    const under = text(screen.querySelector('.xterm-rows'))
    return { hidden, under, seen: hidden ? text(copy?.querySelector('.xterm-rows')) : under }
  })
export const screen = async () => (await layers()).seen
export const see = (re, ms = 20000) =>
  until(
    `${re} on the terminal`,
    async () => {
      const s = await screen()
      return re.test(s) ? s : null
    },
    ms
  )
let seq = 0
/** Types a command, and needs both the drawn output and a file the shell wrote on the host. */
export async function run(h, cmd, ms = 30000) {
  const n = `m${Date.now().toString(36)}${seq++}`
  await type(`${cmd}; echo "$$:$KEEP:$(tty)" > /tmp/${n}; echo done-${n}-$((40+2))`)
  await see(new RegExp(`done-${n}-42`), ms)
  return hx(h, `cat /tmp/${n}`)
}

export const fileTab = (name) =>
  p().locator('[data-active]:visible').filter({ hasText: name }).first()

/** One click on Connect. ok only when the server behind it answers; never throws for a refusal. */
export async function attempt(h, ms = 240000) {
  await hostsPage()
  const t = Date.now(), c = card(h)
  await c.hover()
  await c.getByRole('button', { name: 'Connect', exact: true }).click()
  let ok = false, text = '', back = 0, up = 0
  const seen = new Set()
  while (Date.now() - t < ms) {
    await sleep(500)
    text = (await c.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 600)
    for (const x of await p().locator('[data-sonner-toast]:visible, [role=alert]:visible, [role=alertdialog]:visible').allInnerTexts().catch(() => [])) seen.add(x.replace(/\s+/g, ' ').slice(0, 400))
    if (/Connected/.test(text)) {
      up ||= Date.now()
      const e = (await envs()).find((x) => JSON.stringify(x).includes(h))
      if (e && (await rpc(e.id, 'status.get', {}, 8000).then(() => true, () => false))) { env[h] = e.id; ok = true; break }
      if (Date.now() - up > 60000) break
    } else if (await c.getByRole('button', { name: /^(Connect|Retry|Try again)$/ }).count()) {
      back ||= Date.now()
      if (Date.now() - back > 4000) break
    } else back = 0
  }
  const took = Date.now() - t
  await clear()
  return { ok, ms: took, ...(ok ? {} : { text, seen: [...seen] }) }
}
export async function leave(h) {
  await hostsPage()
  if (await card(h).getByRole('button', { name: 'Disconnect', exact: true }).count()) return disconnect(h)
  await clear()
}
