# Quibo UI Model v3 — Build Specification

Status: **Approved** by Omar (22 Dec 2026) as the first functional Quibo UI version.
Reference prototype: `docs/quibo/ui-v3/prototype-reference.tsx` (exported from the approved Quibo prototype canvas `12340c2c-18da-437f-b774-7a9cfaf43cf2`).

---

## 1. Guiding Rules & Architecture Constraints

1. **Wrap Orca, never patch it.** Reuse Orca's existing UI, components, and defaults as much as possible. Hide Orca surfaces that do not fit Quibo and build Quibo features on top in `src/renderer/src/components/quibo-shell/` and `src/packages/quibo/`.
2. **Do not touch Orca core files.** Any edit to upstream Orca files requires Omar's explicit `orca-core-touch-ok` label. Every ticket in this build MUST be implemented in Quibo-owned files only, importing and composing Orca components where needed.
3. **English only.** All code, docs, comments, UI copy, commit messages, and PR titles must be in English.
4. **Functional first.** Ship clean, working flows before extras (no code explainer in Apps, no extra chrome).
5. **Dark theme native.** Respect Orca's theme tokens; never hardcode white backgrounds or fixed light colors.
6. **No Orca-owned announcements.** Keep Orca startup tips, changelog cards, and promo popups gated off (per Q-453 / Q-473).

---

## 2. Locked Decisions (D1–D12, P7)

Every open proposal from the prototype was resolved using Omar's explicit pick (**D1 = B / Model v3**) and the **Recommended** option for all remaining items:

| ID      | Topic                        | Decision            | Choice Summary                                                                                                                                                                                                                                                                           |
| ------- | ---------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1**  | Main design                  | **B (Recommended)** | **Model v3 — Slack-style org header & minimized sidebar** (org dropdown + status chips, personal avatar menu on org rail, calmer sidebar with `▸ More`).                                                                                                                                 |
| **D2**  | Settings presentation        | **B (Recommended)** | **Slack-style centered modal** keeping Orca's real settings sidebar groups (`AGENTS`, `CONNECTIONS`, `WORKSPACE`, `APP`) plus a separate `ORGANIZATION` group; Esc / ✕ closes with the app visible behind.                                                                               |
| **D3**  | Sign-in & identity           | **A (Recommended)** | **Per-org sign-in (Slack-style)** — each org in the rail is its own session (own email & AI provider account); app preferences remain local with no login.                                                                                                                               |
| **D4**  | Factory view name            | **A (Recommended)** | Keep the name **Pipeline** with tabs: `Board`, `Runs`, `Costs`, `Self-evals`, `Health`. Tasks (tickets) and Pipeline stay separate.                                                                                                                                                      |
| **D5**  | Internal tickets             | **A (Recommended)** | **Same Tasks view with a collapsible `Internal` section & badge** — standing-agent tasks (`QB-I-*`) assigned to Lead, Architect, or Security live alongside Notion tickets with no Notion sync.                                                                                          |
| **D6**  | Onboarding order             | **A (Recommended)** | **Sign in → Org → Code (GitHub only) → Pick repos → Tickets (Notion) → Chat (Slack, optional) → Done**. Repos populate from GitHub first; Slack is optional chat, not a ticket source.                                                                                                   |
| **D7**  | Agents view layout           | **A (Recommended)** | **Two sections**: `Your agents` (standing agents on top) + `Working on tickets` (ticket workers grouped by ticket, collapsed rows expanding on click). Keep Orca's native New Bot dialog as-is.                                                                                          |
| **D8**  | Machines placement           | **A (Recommended)** | **Per-org `Org › Remote hosts`** with Tailscale-style online status (no global machine switcher in the top header); matches Orca's per-agent/ticket Host picker.                                                                                                                         |
| **D9**  | Resource numbers (CPU / RAM) | **A (Recommended)** | **Orca's bottom status bar + clickable per-machine popover** (CPU %, RAM free, RAM-pressure warning when free RAM < 30%), toggleable in `Appearance › Status bar`, never in the top header.                                                                                              |
| **D10** | "Needs you" alerts           | **A (Recommended)** | **Remove "Needs you" from the sidebar**; replace with a **top-bar notification bell + popover** gathering approvals, stuck agents, and failed CI from any screen, plus red attention state on tickets.                                                                                   |
| **D11** | Opening a ticket             | **A (Recommended)** | **Right-side overlay drawer** attached to the right window edge, full height between top bar and status bar, no dimming backdrop; list stays full-width and clickable behind it; resizable left edge; opens compact and expands on demand; shared by Tasks and Pipeline; Esc / ✕ closes. |
| **D12** | Secrets & environments       | **A (Recommended)** | **Two levels**: **Org secrets** (`Org › Secrets`) + **App secrets per environment** (`Dev` / `Staging` / `Prod`) with inherited org secrets list and `overrides org` badge, built on Orca's sealed Project Secrets.                                                                      |
| **P7**  | Agent memory & context       | **A (Recommended)** | **Auto-compact + editable `MEMORY.md`** for persistent standing agents (Lead, Architect, Security).                                                                                                                                                                                      |

Additional product direction locked in:

- **Apps view**: Repos per org showing Pull Requests with filter chips and Orca diff review. No code explainer in v1.
- **Keyboard support**: `Tab`, `Enter`, `Space`, `↑`/`↓` row navigation, `Esc`, and `⌘K` (Ctrl+K) command palette.

---

## 3. Screen-by-Screen Specification & Reusable Orca Components

### 3.1 Shell, Org Rail & Minimized Sidebar (D1 B, D3 A)

- **Org rail (leftmost strip)**:
  - Organization icons (`LH`, `QB`, etc.) to switch active org context.
  - `+` button to add / sign in to another org (launches Onboarding or per-org sign-in).
  - Bottom **personal avatar button** (with online dot) opening the personal menu (shortcuts to personal Orca settings: Profile, Appearance, Notifications, Keyboard shortcuts, AI Provider Accounts, Sign out of current org).
- **Org header (top of sidebar)**:
  - Clickable org title with chevron (`Learning Heroes ▾`) opening the **Org dropdown menu**: `Org settings`, `Members & roles`, `Integrations`, `Remote hosts`, `Budgets`, plus org switcher list.
  - Compact status chips below org title (e.g., connected ticket source `Notion`, repo count `2 apps`).
- **Sidebar navigation**:
  - Primary items: `Home`, `Tasks`, `Pipeline`, `Agents`, `Apps`.
  - Collapsible `▸ More` section holding secondary items: `Automations`, `Accounts`.
  - No `Needs you` sidebar item (moved to top-bar bell per D10 A).
  - Pinned standing-agent quick access (`AGENTS · Lead`) when applicable.
- **Reuse**:
  - `src/renderer/src/components/quibo-shell/QuiboShell.tsx`
  - `src/renderer/src/components/quibo-shell/QuiboSidebar.tsx`
  - `src/renderer/src/components/quibo-shell/QuiboWorkspaceHost.tsx`

### 3.2 Home View

- Keep existing Control Room summary functional (sprint status, attention tickets highlighted in red, quick links to active work). No major redesign required in v1 beyond integrating with the v3 shell and top-bar bell.
- **Reuse**: `src/renderer/src/components/quibo-shell/QuiboShellContent.tsx`, `quibo-sprint-counts.ts`.

### 3.3 Top Bar & Notification Bell (D10 A)

- Keep top bar draggable (`-webkit-app-region: drag`) with no CPU/RAM numbers and no global machine toggle.
- Add **Notification Bell** button with unread count badge when pending approvals, stuck agents, or failed CI exist for the current org.
- Clicking the bell opens a **popover** listing:
  1. Pending human gates / approvals (Merge gate, Spec review, Agent question)
  2. Stuck agents / waiting prompts
  3. Failed CI runs
- Clicking any item closes the popover and opens the corresponding ticket in the shared Ticket Drawer (or Pipeline row). `Esc` closes the popover.
- **Reuse**: `src/renderer/src/components/quibo-shell/QuiboTopBar.tsx`, `quibo-waiting-agents.ts`.

### 3.4 Bottom Status Bar & Resource Popover (D9 A)

- Slim bottom status bar matching Orca's native `StatusBar`.
- Display compact **CPU %** and **RAM free %** indicator for the active org's host(s); highlight with warning tone when RAM free < 30%.
- Clicking the indicator opens a **per-machine resource popover** showing each org host's online status, CPU %, RAM used/free, swap/disk summary, and RAM-pressure warning, with a link to `Org › Remote hosts`.
- Visibility toggleable under `Settings › Appearance › Status bar`.
- **Reuse**:
  - `src/renderer/src/components/status-bar/StatusBar.tsx`
  - `src/renderer/src/components/status-bar/resources/*` (e.g., `use-resource-memory-snapshot`, `resource-usage-open-slices.ts`)
  - `src/renderer/src/components/status-bar/host-connections/use-runtime-host-resources.ts`
  - `src/renderer/src/components/status-bar/host-connections/runtime-host-resources.ts`
  - `src/renderer/src/components/quibo-shell/QuiboStatusBar.tsx`

### 3.5 Slack-Style Settings Modal & Per-Org Sign-In (D2 B, D3 A, D8 A)

- Centered modal overlay (`Esc` or `✕` closes immediately; app remains visible behind).
- Left navigation sidebar inside the modal preserves **Orca's exact group names and items** plus a top **ORGANIZATION** group:
  - **ORGANIZATION**: `Overview`, `Members & roles`, `Workflows`, `Secrets`, `Integrations`, `Remote hosts`, `Budgets`
  - **AGENTS**: `Agents`, `AI Provider Accounts`, `Bots`, `Chat & voice`, `Orchestration`, `Automations`, `Browser & computer use`, `Skills & MCP`
  - **CONNECTIONS**: `Remote hosts`, `Mobile`, `Integrations`, `Sharing`
  - **WORKSPACE**: `Workspaces & input`, `Terminal`, `Git & review`
  - **APP**: `Profile`, `Appearance`, `Notifications`, `Keyboard shortcuts`, `Privacy & security`
- **Per-org sign-in (D3 A)**:
  - Each org has its own signed-in identity (email + AI provider account) and a `Sign out of this org` action.
  - Adding an org via `+` in the org rail signs in for that org without affecting local app preferences.
- **Per-org Remote hosts (D8 A)**:
  - `Org › Remote hosts` lists machines scoped to the current org with Tailscale-style online/offline indicators, CPU/RAM metrics, and pairing/host controls.
- **Reuse**:
  - `src/renderer/src/components/settings/navigation/SettingsSidebar.tsx`
  - `src/renderer/src/components/settings/navigation/SettingsSidebarSearch.tsx`
  - `src/renderer/src/components/settings/navigation/SettingsSidebarPageNav.tsx`
  - `src/renderer/src/components/quibo-shell/use-quibo-settings-return.ts`
  - `src/renderer/src/components/quibo-shell/use-quibo-computer-connections.ts`
  - `src/renderer/src/components/quibo-shell/use-quibo-machine-details.ts`

### 3.6 Shared Ticket Drawer (D11 A)

- Used identically by **Tasks** (Notion and Internal tickets) and **Pipeline** (Board & Runs rows).
- **Geometry & interaction**:
  - Attached flush to the **right edge** of the app window, spanning full height between the top bar and bottom status bar (no floating rounded modal card, no dimming backdrop).
  - The list behind the drawer stays **full width and interactive**: clicking another row immediately switches the drawer to that ticket without closing first.
  - **Resizable**: dragging the left edge handle resizes the drawer (clamped to min `420px` and viewport max).
  - **Close**: `Esc` key or `✕` button closes the drawer and resets expanded state.
  - **Focus & keyboard guard**: Must reuse Orca's focus-restoration and overlay/text-field guards (`palette-focus-restore-target.ts`, `text-field-shortcut-policy.ts`, `visible-overlay.ts`)—no raw `window.addEventListener('keydown')` listeners.
- **Compact mode (default on open)**:
  - Header: Ticket ID, source icon (Notion `N` / Internal badge), title, `Expand ⤢` button, `Open full view ↗` (child view with breadcrumb & `← Back`), and `✕` close button.
  - Body sections:
    1. **Stage / status** (phase dots or stage summary)
    2. **Agents** assigned/active on the ticket (with `Open` button to jump to standing agent chat or worker session)
    3. **Pull Requests** summary (PR number, repo, CI/review status)
    4. Expand CTA: `Expand for links, full activity, runs & costs ⤢`
- **Expanded mode** (clicking `Expand ⤢` widens the drawer and reveals):
  - **Links** (source card, spec, branch, PR, CI run, preview, terminal/cloud session)
  - **Full Activity / Phase Timeline** (stage, status pill, actor, timestamp)
  - **Live Runs** (session name, harness icon, host, Local/Cloud badge, Open action)
  - **Costs** (tokens & EUR spend for the ticket)
  - **Changes tab** (existing diff/mermaid view when available)
- **Reuse**:
  - `src/renderer/src/components/quibo-shell/QuiboTicketDetail.tsx`
  - `src/renderer/src/components/quibo-shell/quibo-ticket-links.ts`
  - `src/renderer/src/components/quibo-shell/quibo-pipeline-rows.ts`

### 3.7 Tasks View (D5 A)

- Built on Orca's Tasks page with a Quibo layer on top:
  - **SourceBar**: displays connected ticket sources with the **Notion logo (`N`)**, Jira, GitHub Issues, active org name, sync status indicator (idle / syncing / error with link to Settings › Integrations).
  - **Controls**: search input, `Internal` toggle chip, `List view` / `Board view` toggle, `+ New ticket` button (creates either a Notion ticket or an Internal `QB-I-*` ticket assigned to Lead / Architect / Security).
  - **Collapsible `Internal` section**: groups internal standing-agent tasks under a collapsible header (`Internal (N)`). Expanding/collapsing works via click and keyboard; clicking any internal task opens the **shared Ticket Drawer** just like Notion tasks.
  - Red attention styling on tickets requiring user action.
  - **Keyboard & focus guard**: List navigation (`↑`/`↓`, `Enter`/`Space`) and focus restoration must reuse Orca's list-nav patterns (`automation-list-keyboard-navigation.ts`, `use-activity-inbox-keyboard.ts`, `palette-focus-restore-target.ts`)—no raw global `keydown` listeners.
- **Reuse**:
  - `src/renderer/src/components/task-page/SourceBar.tsx`
  - `src/renderer/src/components/quibo-shell/QuiboTasksView.tsx`
  - `src/renderer/src/components/quibo-shell/quibo-work-items.ts`
  - `src/renderer/src/components/quibo-shell/quibo-task-selection.ts`
  - `src/renderer/src/components/quibo-shell/quibo-org-notion.ts`

### 3.8 Pipeline View (D4 A, D11 A)

- Keeps the sidebar name **Pipeline** and the 5 tabs: **Board**, **Runs**, **Costs**, **Self-evals**, **Health**.
- **Board / Runs**:
  - Full-width table showing ticket ID, title, phase dots, Local/Cloud badge, PR, review status, and age.
  - Clicking any row opens the **shared Ticket Drawer** in compact mode (widening only on `Expand ⤢`), keeping the list full width behind it.
  - **Keyboard & focus guard**: Row navigation (`↑`/`↓`, `Enter`/`Space`) and focus restoration must reuse Orca's list-nav patterns (`automation-list-keyboard-navigation.ts`, `use-activity-inbox-keyboard.ts`, `palette-focus-restore-target.ts`)—no raw global `keydown` listeners.
- **Costs**, **Self-evals**, **Health**: keep existing Quibo implementations wired into the v3 shell.
- **Reuse**:
  - `src/renderer/src/components/quibo-shell/quibo-pipeline-rows.ts`
  - `src/renderer/src/components/quibo-shell/QuiboUsageTable.tsx`
  - `src/renderer/src/components/quibo-shell/QuiboTicketEvaluation.tsx`
  - `src/renderer/src/components/quibo-shell/quibo-factory-health.ts`

### 3.9 Agents View (D7 A, P7 A)

- **Two-section layout (D7 A)**:
  1. **Your agents** (top card): standing org agents (`Lead`, `Architect`, `Security`), each with `AgentIcon`, current task/status, and click-to-chat.
     - Standing agent chat includes **auto-compact** indicator and an editable **`MEMORY.md`** panel/drawer (P7 A).
  2. **Working on tickets** (bottom card): ticket workers grouped by ticket with collapsed rows that expand on click to show worker session, repo, host, `Local` / `Cloud` badge, status, and terminal/teleport actions.
- **New Bot dialog**: reuse **Orca's native `NewBotDialog` unchanged** from the `+ New bot` button.
- **Reuse**:
  - `src/renderer/src/components/bots/NewBotDialog.tsx`
  - `src/renderer/src/components/bots/NewBotDialogShell.tsx`
  - `src/renderer/src/components/agent/icons/AgentIcon.tsx`
  - `src/renderer/src/components/quibo-shell/QuiboCloudSessionList.tsx`
  - `src/renderer/src/components/quibo-shell/quibo-waiting-agents.ts`

### 3.10 Apps View & Two-Level Secrets (D12 A)

- **Apps list & repo detail**:
  - Lists repositories configured for the active organization.
  - Opening an app shows its **Pull Requests** with filter chips (`All`, `Open`, `Review`, `Merged`), expandable PR row details, linked ticket badge, and `Review diff (Orca)` action.
  - **Out of scope for v1**: no code explainer.
- **Two-level Secrets (D12 A)**:
  - **Org secrets** (`Org › Secrets`): shared org-wide keys (Notion, Slack, shared test accounts), sealed via Orca's secrets backend (Keychain / 1Password / AWS), masked by default with reveal toggle.
  - **App secrets** (per app, per environment: `Development` / `Staging` / `Production`): lists app-level secrets, shows inherited org secrets below, and marks any key shadowing an org secret with an `overrides org` badge.
- **Reuse**:
  - `src/renderer/src/components/github/PRFilterSections.tsx`
  - `src/renderer/src/components/settings/repository/project/ProjectSecretsSection.tsx`

### 3.11 Onboarding Wizard (D6 A)

- Triggered on first run or when adding a new organization via `+` in the org rail.
- **6-step order (GitHub only for code)**:
  1. **Welcome**
  2. **Claude account** (per-org AI provider sign-in)
  3. **Organization** (Create new or Join existing)
  4. **Connectors — Code (GitHub)** → **Pick repos** (repositories populate immediately from GitHub)
  5. **Tickets & Chat** — Ticket source (Notion) + optional Slack chat (explicitly labeled as chat/notifications, not a ticket source)
  6. **Done**
- **Reuse**:
  - `src/renderer/src/components/quibo-shell/use-quibo-add-organisation.ts`
  - `src/renderer/src/components/quibo-shell/use-quibo-org-notion.ts`
  - `src/renderer/src/components/quibo-shell/quibo-no-organisation.ts`

### 3.12 Keyboard Navigation & Command Palette (Reuse Orca — No Custom Palette or Raw Global Listeners)

- **Reuse Orca's Command Palette (`⌘K`, `worktree.palette`, `WorktreeJumpPalette.tsx`)**:
  - Do **not** build a custom Quibo command palette. Orca's `WorktreeJumpPalette` is already mounted globally in `AppRootSurfaces.tsx` and bound to `⌘K` (`Mod+K`).
  - Register Quibo commands (**Go to Tasks**, **Go to Pipeline**, **Go to Agents**, **Go to Apps**, **Open ticket**, **New ticket**, **Switch org**, **Open settings**) through Orca's existing palette/plugin command APIs:
    - Plugin manifest `commands[]` (`src/shared/plugins/contributions/plugin-command-contribution.ts`) -> surfaced automatically in `⌘K` via `buildPluginQuickActions` (`src/renderer/src/components/cmd-j/plugin-quick-actions.ts`) and executed via `executePluginCommand`, and/or Quibo quick-action / extra-source hooks (`src/renderer/src/components/cmd-j/quick-actions.ts`, `palette-extra-sources.ts`) for live ticket search.
- **Reuse Orca's Keybinding Registry & Settings > Keyboard Shortcuts**:
  - Register all Quibo shortcuts through Orca's keybinding registry (`src/shared/keybindings/definitions*.ts` / `src/renderer/src/lib/plugins/commands/plugin-command-keybindings.ts`) so every shortcut appears in **Settings > Keyboard shortcuts** (`ShortcutsPane.tsx`, `shortcut-definition-catalog.ts`) with conflict detection and user overrides.
  - **Zero raw global `window.addEventListener('keydown')` listeners** in Quibo code. Any component-local key handling must stay scoped to the focused container/element and respect `text-field-shortcut-policy.ts`.
- **Mandatory Clash & Bypass Fixes**:
  1. **Remove raw `⌘B` bypass**: Delete the raw `window.addEventListener('keydown')` for `Mod+B` in `src/renderer/src/components/quibo-shell/use-quibo-sidebar-collapsed.ts` (which currently clashes with Orca's `sidebar.left.toggle`). Route Quibo sidebar collapse through Orca's `sidebar.left.toggle` action/store state instead.
  2. **Sync `⌘,` (`app.settings`)**: Ensure Orca's `app.settings` (`Mod+Comma`) opens Quibo's Settings modal (Q-478) in sync with `QuiboShell` state rather than leaving `QuiboShell` section out of sync with Orca's `activeView`.
  3. **Respect Orca's global bindings (no stepping on Orca)**: Do **not** bind Quibo actions to Orca's occupied defaults—specifically `⌘K` (`worktree.palette`), `⌘P` (`worktree.quickOpen`), `⌘N`/`⌘⇧N` (`workspace.create`), `⌘1..9` (`workspace.selectByIndex`), `⌃1..9` (`tab.selectByIndex`), `⌘W` (`tab.close`), `⌘F` (`page.search`), `⌘L` (`sidebar.right.toggle`), `⌘E` (`voice.dictation`), `⌘B` (`sidebar.left.toggle`), or `⌘,` (`app.settings`). Ship Quibo view/ticket commands unbound by default (available in `⌘K` and user-bindable in Settings > Keyboard shortcuts), or reuse Orca's unbound `view.tasks` via `replaces: 'view.tasks'`.
- **List Navigation & Focus Handling**:
  - Reuse Orca's list keyboard nav and focus restoration patterns (`automation-list-keyboard-navigation.ts`, `use-activity-inbox-keyboard.ts`, `palette-focus-restore-target.ts`, `use-opening-focus-ring.ts`, `visible-overlay.ts`):
    - `Tab` / `Shift+Tab`: visible focus rings across controls, rows, and collapsible headers.
    - `↑` / `↓`: row navigation in Tasks (Notion + Internal) and Pipeline lists (yielding when focus is inside an input/textarea).
    - `Enter` / `Space`: activate focused row (opens shared Ticket Drawer) or toggle collapsible sections.
    - `Esc`: closes active overlay in priority order (Command Palette, Settings Modal, New Bot / New Ticket modal, popovers, Ticket Drawer) and restores focus to the trigger.

---

## 4. Verified Orca Component Reuse Map

All paths below were verified in `omarjesusperezortiz/quibo` on `main`:

| Quibo UI v3 Feature            | Verified Orca File(s) to Reuse                                                                                                                                                                                                                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New Bot dialog                 | `src/renderer/src/components/bots/NewBotDialog.tsx`, `NewBotDialogShell.tsx`                                                                                                                                                                                                                              |
| Settings modal sidebar         | `src/renderer/src/components/settings/navigation/SettingsSidebar.tsx`, `SettingsSidebarSearch.tsx`, `SettingsSidebarPageNav.tsx`                                                                                                                                                                          |
| Tasks source picker            | `src/renderer/src/components/task-page/SourceBar.tsx`                                                                                                                                                                                                                                                     |
| Apps PR filters                | `src/renderer/src/components/github/PRFilterSections.tsx`                                                                                                                                                                                                                                                 |
| Status bar & CPU/RAM           | `src/renderer/src/components/status-bar/StatusBar.tsx`, `src/renderer/src/components/status-bar/resources/*`, `src/renderer/src/components/status-bar/host-connections/use-runtime-host-resources.ts`                                                                                                     |
| Org & App secrets              | `src/renderer/src/components/settings/repository/project/ProjectSecretsSection.tsx`                                                                                                                                                                                                                       |
| Standing & worker icons        | `src/renderer/src/components/agent/icons/AgentIcon.tsx`                                                                                                                                                                                                                                                   |
| Command Palette (⌘K)           | `src/renderer/src/components/worktree-jump/WorktreeJumpPalette.tsx`, `src/renderer/src/components/cmd-j/plugin-quick-actions.ts`, `palette-extra-sources.ts`, `src/shared/plugins/contributions/plugin-command-contribution.ts`                                                                           |
| Keybinding registry & Settings | `src/shared/keybindings/definitions.ts`, `src/renderer/src/lib/plugins/commands/plugin-command-keybindings.ts`, `src/renderer/src/hooks/app-commands/use-global-keybindings.ts`, `src/renderer/src/components/settings/shortcuts/ShortcutsPane.tsx`                                                       |
| List navigation & focus        | `src/renderer/src/components/automations/listing/automation-list-keyboard-navigation.ts`, `src/renderer/src/components/activity/inbox/use-activity-inbox-keyboard.ts`, `src/renderer/src/components/cmd-j/palette-focus-restore-target.ts`, `src/renderer/src/lib/keyboard/text-field-shortcut-policy.ts` |

---

## 5. Acceptance Criteria

1. **Zero Orca core edits**: `git diff origin/main --name-only` for every UI v3 PR touches only Quibo-owned files (`src/renderer/src/components/quibo-shell/**`, `src/packages/quibo/**`, `scripts/smoke/real-app/**`, `docs/quibo/**`).
2. **Checks green**: `pnpm tc:web`, `pnpm tc:node`, relevant `vitest` suites, and `quibo-ci` pass on every PR.
3. **Real-app verification**: After install on the Mac mini, the real-app smoke test passes with zero console errors, no Orca announcements/tips rendered, top bar draggable, Tasks (Notion + collapsible Internal) and Pipeline both opening the shared right-edge drawer, Settings modal opening/closing with `Esc`, Bell popover showing attention items, Status bar showing CPU/RAM popover, and keyboard navigation (`↑`/`↓`, `Enter`/`Space`, `Esc`, `⌘K`) working end to end.
