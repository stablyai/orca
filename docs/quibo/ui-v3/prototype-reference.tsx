/* oxlint-disable */
/* eslint-disable */
// Reference prototype exported from canvas 12340c2c-18da-437f-b774-7a9cfaf43cf2 (read-only reference).
import {
useState,
useEffect,
Page,
Section,
Table,
Text,
useGrokTheme,
ReactNode,
CSSProperties,
ChangeEvent,
KeyboardEvent,
MouseEvent,
useRef,
Diagram,
Sequence,
CodeBlock,
} from "grok/canvas";

type OrgId = "lh" | "qb";
type ViewId = "home" | "needs" | "tasks" | "agents" | "factory" | "automations" | "accounts" | "machines" | "settings" | "project" | "bots" | "lead" | "agentchat" | "apps";
type FactoryTab = "pipeline" | "runs" | "costs" | "evals" | "health";
type MachineScope = "mini" | "all";
type SettingsTab = "org" | "rbac" | "workflows" | "secrets" | "integrations" | "budgets" | "agents-cfg" | "profiles" | "bots-cfg" | "chat-voice" | "orchestration" | "automations-cfg" | "browser-use" | "skills-mcp" | "machines" | "mobile" | "integrations-orca" | "sharing" | "workspaces-input" | "terminal" | "git-review" | "account" | "appearance" | "notifications" | "shortcuts" | "privacy" | "orgs";
type PhaseState = "done" | "active" | "stuck" | "pending";
type TimeRange = "7d" | "30d" | "all";

interface NavEntry {
view: ViewId;
label: string;
factoryTab?: FactoryTab;
ticketId?: string | null;
sessionId?: string;
}

interface OrgData {
id: OrgId;
short: string;
name: string;
profile: string;
subtitle: string;
db: string;
repos: { name: string; live: number }[];
workersUsed: number;
workersMax: number;
agentsCount: number;
cpuPct: number;
ramUsed: string;
ramFreePct: number;
diskFree: string;
swapUsed: string;
uptime: string;
loadAvg: string;
quotaWeekly: number;
quotaWindow: number;
sprint: { total: number; inProgress: number; review: number; notStarted: number; done: number };
}

interface GateItem {
id: string;
org: OrgId;
kind: "Merge gate" | "Spec review" | "Agent question";
ticket: string;
title: string;
detail: string;
meta: string;
pr?: string;
options?: string[];
state: "pending" | "approved" | "changes" | "answered";
answer?: string;
}

interface TaskItem {
id: string;
org: OrgId;
title: string;
status: "Not started" | "In progress" | "Review" | "To test" | "To be deployed" | "Done";
priority: "High" | "Medium" | "Low";
assignee: string;
edited: string;
summary: string;
bullets: string[];
flowStep: string;
worktree: string;
spend: string;
sessionId?: string;
}

interface SessionItem {
id: string;
org: OrgId;
name: string;
repo: string;
host: "Mac mini" | "MacBook" | "Claude Cloud";
runtime: "local" | "cloud";
ticket: string;
status: "Active" | "Waiting approval" | "PR Ready" | "Running";
branch: string;
pr?: string;
cloudUrl?: string;
teleportCmd?: string;
terminalLines: string[];
}

interface AutoRun {
at: string;
summary: string;
duration: string;
ok: boolean;
}

interface AutoItem {
id: string;
org: OrgId;
name: string;
trigger: string;
triggerKind: "Cron" | "Webhook";
desc: string;
lastRun: string;
active: boolean;
runs: AutoRun[];
}

interface PhaseDetail {
label: string;
state: PhaseState;
at: string;
actor: string;
}

interface CiCheck {
name: string;
status: "pass" | "fail" | "running";
duration: string;
}

interface PipelineRow {
id: string;
org: OrgId;
title: string;
kind: "feature" | "bugfix" | "chore";
phases: [PhaseState, PhaseState, PhaseState, PhaseState, PhaseState, PhaseState];
phaseDetails: PhaseDetail[];
runtime: "local" | "cloud";
agent: string;
sessionId: string;
pr: string;
ci: "Green" | "Running" | "Failed" | "—";
ciChecks: CiCheck[];
review: "Approved" | "Pending" | "Changes" | "—";
reviewSummary: string;
age: string;
costEur: string;
tokens: string;
evalScore?: number;
gateId?: string;
statusGroup: "Running" | "Needs review" | "Stuck" | "Merged";
stuckReason?: string;
}

interface CostWeek {
week: string;
eur: number;
tokensM: number;
}

interface CostAgentRow {
agent: string;
sessionId: string;
runtime: "local" | "cloud";
tickets: number;
tokens: string;
eur: string;
}

interface ExpensiveTicket {
id: string;
org: OrgId;
title: string;
agent: string;
tokens: string;
eur: string;
rounds: number;
}

interface EvalRow {
id: string;
org: OrgId;
title: string;
score: number;
ciFirstPass: boolean;
reviewRounds: number;
reverted: boolean;
specAdherence: number;
agent: string;
}

interface EvalTrendPoint {
week: string;
score: number;
}

interface WeakPromptRow {
prompt: string;
avgScore: number;
issue: string;
runs: number;
}

const PHASE_LABELS = ["Spec", "Approve", "Implement", "Verify", "Review", "Merge"] as const;

const ORGS: Record<OrgId, OrgData> = {
lh: {
id: "lh",
short: "LH",
name: "Learning Heroes",
profile: "lh-prod",
subtitle: "Notion connected · 2 repos",
db: "postgres://quibo_lh",
repos: [
{ name: "learning-heroes-ai", live: 2 },
{ name: "lh-universe", live: 1 },
],
workersUsed: 5,
workersMax: 8,
agentsCount: 8,
cpuPct: 85,
ramUsed: "12.3 / 16 GB",
ramFreePct: 23,
diskFree: "22.4 GB free",
swapUsed: "1.7 / 3 GB",
uptime: "5h 37m",
loadAvg: "14.23 / 7.65 / 7.46",
quotaWeekly: 62,
quotaWindow: 14,
sprint: { total: 87, inProgress: 10, review: 1, notStarted: 25, done: 51 },
},
qb: {
id: "qb",
short: "QB",
name: "Quibo",
profile: "qb-personal",
subtitle: "Notion connected · 2 repos",
db: "postgres://quibo_personal",
repos: [
{ name: "quibo", live: 4 },
{ name: "quibo-ops", live: 1 },
],
workersUsed: 2,
workersMax: 8,
agentsCount: 5,
cpuPct: 34,
ramUsed: "8.0 / 16 GB",
ramFreePct: 50,
diskFree: "22.4 GB free",
swapUsed: "1.2 / 3 GB",
uptime: "7h 27m",
loadAvg: "3.74 / 4.74 / 5.15",
quotaWeekly: 28,
quotaWindow: 5,
sprint: { total: 106, inProgress: 3, review: 2, notStarted: 4, done: 97 },
},
};

const INITIAL_GATES: GateItem[] = [
{
id: "g-1",
org: "lh",
kind: "Merge gate",
ticket: "ET-3541",
title: "PR #2251: Trial wording & renewal banner (C19 / C20)",
detail: "Tester verified checkout wording and restored both demo pricings to trial_days=0. CI green (14/14 checks).",
meta: "Mac mini · lh-universe · €1.42 / €5.00",
pr: "#2251",
state: "pending",
},
{
id: "g-2",
org: "lh",
kind: "Spec review",
ticket: "ET-3601",
title: "[Front Payments] Single-step 12-installment checkout + lead capture",
detail: "LH Lead Agent drafted the 6-file plan for Whop checkout + pre-payment email capture. Needs Omar sign-off before coding.",
meta: "Mac mini · lh-universe · Spec gate",
state: "pending",
},
{
id: "g-3",
org: "lh",
kind: "Agent question",
ticket: "ET-3588",
title: "Auth E2E — keep Google/Facebook social login on password-reset callback?",
detail: "Worker paused on auth.spec.ts after 3 retries: callback route supports both password and social login; confirm whether to test both.",
meta: "Mac mini · learning-heroes-ai · 4m ago",
options: ["Test both password + social", "Password callback only"],
state: "pending",
},
{
id: "g-4",
org: "qb",
kind: "Merge gate",
ticket: "Q-434",
title: "PR #468: Q-434 branding overlay without patching Orca core",
detail: "Reverts bulk Orca->Quibo renames in src/cli and src/shared; keeps user-visible Quibo labels in the wrapper layer.",
meta: "Mac mini · quibo · CI passing",
pr: "#468",
state: "pending",
},
{
id: "g-5",
org: "qb",
kind: "Agent question",
ticket: "Q-441",
title: "Cloud session poller — keep 30s interval or switch to 60s?",
detail: "Vitest mock timed out on 30s fake timers in QuiboAgentsView.test.tsx. Confirm target poll interval.",
meta: "Claude Cloud · quibo · 12m ago",
options: ["Keep 30s + fix test timer", "Switch to 60s"],
state: "pending",
},
];

const TASKS: TaskItem[] = [
{
id: "ET-3601",
org: "lh",
title: "[Front Payments] — Implement new checkout UI and flow (1/2: checkout UI + lead capture)",
status: "To test",
priority: "High",
assignee: "Omar Perez Ortiz",
edited: "20h",
summary: "Implement new checkout design in Front Payments: 12 installments in a single step, clear price and savings breakdown, email lead capture before payment, and account creation after payment.",
bullets: [
"Merge 12-installment payment into a single step; keep single payment option.",
"Highlight savings compared with total price and show selected item price.",
"Register user as a lead with email before checkout; link purchase afterwards.",
"After payment confirmation, set password or Google/Facebook social login.",
],
flowStep: "Spec Gate -> Worker",
worktree: "wt/et-3601-checkout",
spend: "€0.42 / €5.00",
sessionId: "s-lead-lh",
},
{
id: "ET-3541",
org: "lh",
title: "[Auth / Checkout] — Trial wording & renewal banner (C19 / C20)",
status: "Review",
priority: "High",
assignee: "Omar Perez Ortiz",
edited: "2h",
summary: "Verify C19 checkout trial copy and C20 renewal banner against demo pricing with trial_days=7, then restore demo pricing to 0.",
bullets: [
"Admin profile switch verified and demo pricing restored to 0.",
"PR #2251 green across 14 CI checks; waiting on Merge Gate.",
],
flowStep: "Review -> Merge Gate",
worktree: "wt/et-3541-trial",
spend: "€1.42 / €5.00",
sessionId: "s-main-lh",
},
{
id: "ET-3588",
org: "lh",
title: "[Auth E2E] — Password-reset social login callback",
status: "In progress",
priority: "High",
assignee: "Omar Perez Ortiz",
edited: "5h",
summary: "Fix auth.spec.ts E2E regression on password-reset callback when social login providers are enabled.",
bullets: [
"Reproduced callback redirect mismatch in Playwright.",
"Waiting on Omar's answer in Needs you before final retry.",
],
flowStep: "Stuck in Verify",
worktree: "wt/et-3588-auth-e2e",
spend: "€0.98 / €5.00",
sessionId: "s-main-lh",
},
{
id: "ET-3549",
org: "lh",
title: "[Universe] — Add the 'Recomendado para ti' row with personalized cards",
status: "In progress",
priority: "Medium",
assignee: "Omar Perez Ortiz",
edited: "4d",
summary: "Render personalized program cards on the Universe home feed using the recommendation endpoint.",
bullets: [
"Reuse ProgramCard dark-theme tokens.",
"Fallback gracefully when user has no history.",
],
flowStep: "Worker (coding) -> CI",
worktree: "wt/et-3549-recs",
spend: "€0.64 / €5.00",
sessionId: "s-main-lh",
},
{
id: "ET-3562",
org: "lh",
title: "[Front Nexus] — Hero Universe: challenge participants leaderboard",
status: "Review",
priority: "High",
assignee: "Omar Perez Ortiz",
edited: "1h",
summary: "Show weekly challenge participants with rank, streak and cohort filter.",
bullets: [
"Paginated query with 60s cache.",
"PR #2255 open and green in CI (built on Claude Cloud).",
],
flowStep: "Review -> Merge Gate",
worktree: "cloud/et-3562",
spend: "€1.18 / €5.00",
sessionId: "s-cloud-lh",
},
{
id: "ET-3570",
org: "lh",
title: "[Nexus] — Audit roles & migrate all users off Super Admin",
status: "Done",
priority: "High",
assignee: "Omar Perez Ortiz",
edited: "1d",
summary: "Replace legacy Super Admin role checks with scoped permissions across admin routes.",
bullets: [
"Migration script dry-run verified on staging.",
"Merged in PR #2244; self-eval score 84/100.",
],
flowStep: "Merged (#2244)",
worktree: "cleaned",
spend: "€2.05 / €5.00",
sessionId: "s-main-lh",
},
{
id: "Q-444",
org: "qb",
title: "Q-444: Factory view per org (Pipeline, Costs, Self-evals, Health)",
status: "In progress",
priority: "High",
assignee: "Claude Cloud",
edited: "18m",
summary: "Move quibo.quibo-factory pipeline panel from right sidebar into main Factory view with Local/Cloud badge and add Costs, Self-evals, and Health tabs.",
bullets: [
"Quibo-only code under src/renderer/src/components/quibo-shell/.",
"Zero Orca core edits; passes CI wrapper guard #458.",
],
flowStep: "Implement -> Verify",
worktree: "cloud/q-444-factory",
spend: "€0.96 / €5.00",
sessionId: "s-cloud-qb",
},
{
id: "Q-434",
org: "qb",
title: "Q-434: Branding overlay, and undo bulk Orca->Quibo rename in src/cli and src/shared",
status: "Review",
priority: "High",
assignee: "quibo-lead",
edited: "22m",
summary: "Quibo wraps Orca instead of patching it. Keep a single Quibo branding overlay for user-visible strings and restore upstream Orca text in core files.",
bullets: [
"Single branding overlay source for user-visible 'Quibo' labels.",
"Preserves userData folder, Keychain names, bundle id and quibo:// scheme.",
"CI guard (#458) enforces wrapper boundary on every PR.",
],
flowStep: "Review -> Merge",
worktree: "wt/quibo-ticket-104",
spend: "€1.54 / €5.00",
sessionId: "s-qb-lead",
},
{
id: "Q-441",
org: "qb",
title: "Q-441: Show Local vs Claude Cloud sessions in Agents view with teleport action",
status: "In progress",
priority: "High",
assignee: "Claude Cloud",
edited: "12m",
summary: "Surface Claude Cloud sessions alongside local Mac mini sessions in Fleet Tree and Agents tabs with ticket, status, branch/PR, claude.ai/code link and Teleport to Mac mini.",
bullets: [
"Add Local / Cloud badge in QuiboAgentsView without touching Orca core.",
"Poll git remote claude/* branches and open PRs.",
"One-click Teleport runs claude --teleport <session_id> in a local terminal.",
],
flowStep: "Stuck in Verify",
worktree: "cloud/session_019a",
spend: "€0.48 / €5.00",
sessionId: "s-cloud-qb",
},
{
id: "Q-435",
org: "qb",
title: "Q-435: Move pre-wrap Quibo logic out of 14 Orca UI components",
status: "Done",
priority: "Medium",
assignee: "Claude Cloud",
edited: "4h",
summary: "Extracted Quibo-specific logic from 14 Orca components into the wrapper layer (PR #465, #469).",
bullets: [
"0 behavioral regressions in real-app CDP smoke suite (#462).",
"Merged cleanly after 2-parent Orca history reconnect (#466).",
],
flowStep: "Done (merged #469)",
worktree: "cleaned",
spend: "€0.74 / €5.00",
sessionId: "s-qb-lead",
},
];

const SESSIONS: SessionItem[] = [
{
id: "s-main-lh",
org: "lh",
name: "quibo-ticket-1-e926e16e",
repo: "learning-heroes-ai",
host: "Mac mini",
runtime: "local",
ticket: "ET-3541",
status: "Active",
branch: "feat/et-3541-trial-wording",
pr: "#2251",
terminalLines: [
"[quibo-engine -> orcad RPC: orchestration.dispatch]",
"Run C19 & C20 trial wording verification against PR #2251 head.",
"",
"● Orca agent-hooks: tool.complete (playwright-check)",
"  ✓ PATCH demo pricings -> trial_days=7 (200 OK)",
"  ✓ C19 checkout wording: PASS",
"  ✓ C20 renewal banner: PASS",
"  ✓ PATCH demo pricings -> trial_days=0 (restored & verified)",
"  -> Gate opened in Needs you (PR #2251 ready for merge approval)",
],
},
{
id: "s-lead-lh",
org: "lh",
name: "main (LH Lead Agent)",
repo: "learning-heroes-ai",
host: "MacBook",
runtime: "local",
ticket: "ET-3601",
status: "Active",
branch: "main",
terminalLines: [
"● LH Lead Agent connected via Tailscale (orcad WS)",
"  Synced 87 Notion tasks for Learning Heroes (lh-prod).",
"  - ET-3601: spec drafted and queued in Needs you.",
"  - ET-3549: worker active on Mac mini (5/8 slots used).",
"  Waiting for Omar's approval on ET-3601 before dispatching worker.",
],
},
{
id: "s-cloud-lh",
org: "lh",
name: "cloud-et-3562-leaderboard",
repo: "lh-universe",
host: "Claude Cloud",
runtime: "cloud",
ticket: "ET-3562",
status: "PR Ready",
branch: "claude/et-3562-leaderboard",
pr: "#2255",
cloudUrl: "https://claude.ai/code/session_019b7f2c",
teleportCmd: "claude --teleport session_019b7f2c",
terminalLines: [
"Cloud session completed unit tests & typecheck (0 local CPU used).",
"Branch pushed: origin/claude/et-3562-leaderboard",
"PR #2255 opened · CI green · Ready to review or teleport to Mac mini.",
],
},
{
id: "s-qb-lead",
org: "qb",
name: "quibo-lead",
repo: "quibo",
host: "Mac mini",
runtime: "local",
ticket: "Q-434",
status: "Active",
branch: "main",
pr: "#468",
terminalLines: [
"● Quibo-ops STATUS.md, PRs #458-#469",
"  ✓ #458 CI guard for Orca wrapper boundary merged",
"  ✓ #466 2-parent merge reconnected Orca upstream history (389 -> 39 conflicts)",
"  ✓ #469 14 components moved to Quibo wrapper layer (from Claude Cloud)",
"  -> Watching #468 final smoke check before installing new build.",
],
},
{
id: "s-cloud-qb",
org: "qb",
name: "cloud-q-441-sessions-ui",
repo: "quibo",
host: "Claude Cloud",
runtime: "cloud",
ticket: "Q-441",
status: "Running",
branch: "claude/q-441-cloud-sessions-ui",
pr: "#471",
cloudUrl: "https://claude.ai/code/session_019a4e10",
teleportCmd: "claude --teleport session_019a4e10",
terminalLines: [
"Running in Claude Cloud (Anthropic container · 0% Mac mini CPU).",
"Editing src/renderer/src/components/quibo-shell/QuiboAgentsView.tsx",
"Running pnpm tc:web && vitest QuiboAgentsView.test.tsx...",
],
},
];

const INITIAL_AUTOS: AutoItem[] = [
{
id: "a-1",
org: "lh",
name: "Notion task watcher",
trigger: "Cron · 30s",
triggerKind: "Cron",
desc: "Syncs LH Notion DB -> quibo-engine tickets & dispatches eligible flows",
lastRun: "Last: 12s ago (140ms)",
active: true,
runs: [
{ at: "12:43:48", summary: "0 new · 1 updated (ET-3541 -> Merge gate)", duration: "140ms", ok: true },
{ at: "12:43:18", summary: "No delta (87 tasks in sync)", duration: "118ms", ok: true },
{ at: "12:42:48", summary: "1 updated (ET-3588 -> Needs you)", duration: "162ms", ok: true },
],
},
{
id: "a-2",
org: "lh",
name: "GitHub PR & CI webhook",
trigger: "Webhook · Instant",
triggerKind: "Webhook",
desc: "Advances ticket to tester/review immediately when CI turns green",
lastRun: "Last: 2m ago (#2251)",
active: true,
runs: [
{ at: "12:41:02", summary: "PR #2251 checks_completed (14/14 green) -> Needs you", duration: "88ms", ok: true },
{ at: "12:36:14", summary: "PR #2255 opened (ET-3562) -> CI started", duration: "95ms", ok: true },
{ at: "12:22:09", summary: "PR #2249 auth.spec.ts failed (3/3) -> paused worker", duration: "104ms", ok: false },
],
},
{
id: "a-3",
org: "lh",
name: "Stale lease & daemon sweep",
trigger: "Cron · 5m",
triggerKind: "Cron",
desc: "Releases lapsed Postgres leases and cleans stray test daemons on Mac mini",
lastRun: "Last: 4m ago (0 stale)",
active: true,
runs: [
{ at: "12:40:00", summary: "5 active leases healthy · RAM 23% free", duration: "210ms", ok: true },
{ at: "12:35:00", summary: "Cleaned 1 idle playwright worker · freed 380 MB", duration: "295ms", ok: true },
],
},
{
id: "a-4",
org: "qb",
name: "Green PR auto-merger",
trigger: "Cron · 30m",
triggerKind: "Cron",
desc: "Merges tested green PRs on quibo and checks wrapper boundary guard (#458)",
lastRun: "Last: 8m ago (#469)",
active: true,
runs: [
{ at: "12:36:00", summary: "Merged PR #469 (Q-435) · wrapper guard PASS", duration: "420ms", ok: true },
{ at: "12:06:00", summary: "Merged PR #466 (2-parent Orca merge)", duration: "510ms", ok: true },
],
},
{
id: "a-5",
org: "qb",
name: "Claude Cloud branch poller",
trigger: "Cron · 2m",
triggerKind: "Cron",
desc: "Detects claude/* branches and links cloud sessions to Notion tickets",
lastRun: "Last: 45s ago (2 active)",
active: true,
runs: [
{ at: "12:43:15", summary: "Tracked claude/q-441 & claude/q-444 (2 active)", duration: "190ms", ok: true },
{ at: "12:41:15", summary: "Linked PR #472 -> Q-444", duration: "205ms", ok: true },
],
},
];

const FACTORY_PIPELINE: PipelineRow[] = [
{
id: "ET-3541",
org: "lh",
title: "Trial wording & renewal banner (C19 / C20)",
kind: "feature",
phases: ["done", "done", "done", "done", "done", "active"],
phaseDetails: [
{ label: "Spec", state: "done", at: "10:12", actor: "LH Lead Agent" },
{ label: "Approve", state: "done", at: "10:19", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "11:04", actor: "worker-1 (Mac mini)" },
{ label: "Verify", state: "done", at: "11:38", actor: "tester (Playwright)" },
{ label: "Review", state: "done", at: "12:05", actor: "auto-reviewer" },
{ label: "Merge", state: "active", at: "waiting", actor: "Needs you (Omar)" },
],
runtime: "local",
agent: "worker-1 (Mac mini)",
sessionId: "s-main-lh",
pr: "#2251",
ci: "Green",
ciChecks: [
{ name: "typecheck (web + api)", status: "pass", duration: "34s" },
{ name: "oxlint", status: "pass", duration: "9s" },
{ name: "vitest unit suite", status: "pass", duration: "48s" },
{ name: "playwright checkout C19/C20", status: "pass", duration: "1m 12s" },
],
reviewSummary: "Auto-reviewer approved: copy matches Figma, demo pricing restored to trial_days=0. 0 open threads.",
review: "Pending",
age: "2h 14m",
costEur: "€1.42",
tokens: "285K",
gateId: "g-1",
statusGroup: "Needs review",
},
{
id: "ET-3588",
org: "lh",
title: "Auth E2E — password-reset social login callback",
kind: "bugfix",
phases: ["done", "done", "done", "stuck", "pending", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "07:05", actor: "LH Lead Agent" },
{ label: "Approve", state: "done", at: "07:12", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "08:40", actor: "worker-2 (Mac mini)" },
{ label: "Verify", state: "stuck", at: "09:15", actor: "worker-2 (3x failed)" },
{ label: "Review", state: "pending", at: "—", actor: "pending" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "local",
agent: "worker-2 (Mac mini)",
sessionId: "s-main-lh",
pr: "#2249",
ci: "Failed",
ciChecks: [
{ name: "typecheck (web + api)", status: "pass", duration: "31s" },
{ name: "oxlint", status: "pass", duration: "8s" },
{ name: "playwright auth.spec.ts", status: "fail", duration: "1m 44s" },
],
reviewSummary: "Paused in Verify: auth.spec.ts failed 3x on Google/Facebook callback redirect. Question opened in Needs you.",
review: "Changes",
age: "5h 40m",
costEur: "€0.98",
tokens: "198K",
gateId: "g-3",
statusGroup: "Stuck",
stuckReason: "Stuck in Verify: auth.spec.ts failed 3x on social callback — waiting on Needs you answer.",
},
{
id: "ET-3562",
org: "lh",
title: "Hero Universe challenge participants leaderboard",
kind: "feature",
phases: ["done", "done", "done", "done", "active", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "11:10", actor: "LH Lead Agent" },
{ label: "Approve", state: "done", at: "11:14", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "11:52", actor: "claude-cloud-2" },
{ label: "Verify", state: "done", at: "12:12", actor: "claude-cloud-2" },
{ label: "Review", state: "active", at: "12:18", actor: "auto-reviewer" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "cloud",
agent: "claude-cloud-2",
sessionId: "s-cloud-lh",
pr: "#2255",
ci: "Green",
ciChecks: [
{ name: "typecheck", status: "pass", duration: "29s" },
{ name: "vitest leaderboard", status: "pass", duration: "22s" },
{ name: "bundle size check", status: "pass", duration: "14s" },
],
reviewSummary: "Built in Claude Cloud (0% local CPU). 1 minor suggestion on pagination cache TTL; CI green.",
review: "Pending",
age: "1h 05m",
costEur: "€1.18",
tokens: "238K",
statusGroup: "Needs review",
},
{
id: "ET-3549",
org: "lh",
title: "Add 'Recomendado para ti' personalized row",
kind: "feature",
phases: ["done", "done", "active", "pending", "pending", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "12:02", actor: "LH Lead Agent" },
{ label: "Approve", state: "done", at: "12:08", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "active", at: "running", actor: "worker-3 (Mac mini)" },
{ label: "Verify", state: "pending", at: "—", actor: "pending" },
{ label: "Review", state: "pending", at: "—", actor: "pending" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "local",
agent: "worker-3 (Mac mini)",
sessionId: "s-main-lh",
pr: "—",
ci: "Running",
ciChecks: [
{ name: "local typecheck", status: "running", duration: "12s" },
],
reviewSummary: "Worker is implementing ProgramCard row and empty-history fallback.",
review: "—",
age: "38m",
costEur: "€0.64",
tokens: "128K",
statusGroup: "Running",
},
{
id: "ET-3570",
org: "lh",
title: "Audit roles & migrate users off Super Admin",
kind: "chore",
phases: ["done", "done", "done", "done", "done", "done"],
phaseDetails: [
{ label: "Spec", state: "done", at: "Yesterday 14:10", actor: "LH Lead Agent" },
{ label: "Approve", state: "done", at: "Yesterday 14:25", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "Yesterday 16:02", actor: "worker-1 (Mac mini)" },
{ label: "Verify", state: "done", at: "Yesterday 16:40", actor: "tester" },
{ label: "Review", state: "done", at: "Yesterday 17:15", actor: "Omar Perez Ortiz" },
{ label: "Merge", state: "done", at: "Yesterday 17:20", actor: "merged #2244" },
],
runtime: "local",
agent: "worker-1 (Mac mini)",
sessionId: "s-main-lh",
pr: "#2244",
ci: "Green",
ciChecks: [
{ name: "typecheck + lint", status: "pass", duration: "41s" },
{ name: "migration dry-run", status: "pass", duration: "18s" },
{ name: "RBAC integration tests", status: "pass", duration: "54s" },
],
reviewSummary: "Merged cleanly after 3 review rounds. Evaluator agent scored 84/100 (92% spec adherence).",
review: "Approved",
age: "1d",
costEur: "€2.05",
tokens: "412K",
evalScore: 84,
statusGroup: "Merged",
},
{
id: "Q-444",
org: "qb",
title: "Factory view per org (Pipeline, Costs, Self-evals, Health)",
kind: "feature",
phases: ["done", "done", "active", "pending", "pending", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "12:27", actor: "quibo-lead" },
{ label: "Approve", state: "done", at: "12:28", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "active", at: "running", actor: "claude-cloud-1" },
{ label: "Verify", state: "pending", at: "—", actor: "pending" },
{ label: "Review", state: "pending", at: "—", actor: "pending" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "cloud",
agent: "claude-cloud-1",
sessionId: "s-cloud-qb",
pr: "#472",
ci: "Running",
ciChecks: [
{ name: "orca-wrapper-guard (#458)", status: "pass", duration: "6s" },
{ name: "pnpm tc:web", status: "running", duration: "19s" },
],
reviewSummary: "Draft PR #472 open from Claude Cloud; zero Orca core files touched.",
review: "—",
age: "18m",
costEur: "€0.96",
tokens: "194K",
statusGroup: "Running",
},
{
id: "Q-434",
org: "qb",
title: "Branding overlay & undo bulk Orca->Quibo rename",
kind: "chore",
phases: ["done", "done", "done", "done", "active", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "10:40", actor: "quibo-lead" },
{ label: "Approve", state: "done", at: "10:44", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "11:35", actor: "quibo-lead (Mac mini)" },
{ label: "Verify", state: "done", at: "12:10", actor: "CDP smoke suite" },
{ label: "Review", state: "active", at: "12:20", actor: "auto-merge check" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "local",
agent: "quibo-lead (Mac mini)",
sessionId: "s-qb-lead",
pr: "#468",
ci: "Green",
ciChecks: [
{ name: "orca-wrapper-guard (#458)", status: "pass", duration: "5s" },
{ name: "pnpm tc:node + tc:cli + tc:web", status: "pass", duration: "44s" },
{ name: "real-app CDP smoke (#462)", status: "pass", duration: "1m 02s" },
],
reviewSummary: "Only user-visible strings wrapped in Quibo overlay; 216 upstream Orca symbols restored.",
review: "Pending",
age: "1h 22m",
costEur: "€1.54",
tokens: "310K",
gateId: "g-4",
statusGroup: "Needs review",
},
{
id: "Q-441",
org: "qb",
title: "Show Local vs Claude Cloud sessions in Agents view",
kind: "feature",
phases: ["done", "done", "done", "stuck", "pending", "pending"],
phaseDetails: [
{ label: "Spec", state: "done", at: "09:30", actor: "quibo-lead" },
{ label: "Approve", state: "done", at: "09:32", actor: "Omar Perez Ortiz" },
{ label: "Implement", state: "done", at: "10:50", actor: "claude-cloud-3" },
{ label: "Verify", state: "stuck", at: "11:20", actor: "claude-cloud-3 (timeout)" },
{ label: "Review", state: "pending", at: "—", actor: "pending" },
{ label: "Merge", state: "pending", at: "—", actor: "pending" },
],
runtime: "cloud",
agent: "claude-cloud-3",
sessionId: "s-cloud-qb",
pr: "#471",
ci: "Failed",
ciChecks: [
{ name: "orca-wrapper-guard (#458)", status: "pass", duration: "6s" },
{ name: "vitest QuiboAgentsView.test.tsx", status: "fail", duration: "30s" },
],
reviewSummary: "Blocked on mocked git remote claude/* timer; question opened in Needs you.",
review: "—",
age: "3h 10m",
costEur: "€0.48",
tokens: "102K",
gateId: "g-5",
statusGroup: "Stuck",
stuckReason: "Stuck in Verify: vitest timeout polling mocked git remote claude/* refs.",
},
{
id: "Q-435",
org: "qb",
title: "Move pre-wrap Quibo logic out of 14 Orca UI components",
kind: "chore",
phases: ["done", "done", "done", "done", "done", "done"],
phaseDetails: [
{ label: "Spec", state: "done", at: "08:15", actor: "quibo-lead" },
{ label: "Approve", state: "done", at: "08:16", actor: "auto (autonomous)" },
{ label: "Implement", state: "done", at: "09:40", actor: "claude-cloud-2" },
{ label: "Verify", state: "done", at: "10:02", actor: "CDP smoke" },
{ label: "Review", state: "done", at: "10:15", actor: "quibo-lead" },
{ label: "Merge", state: "done", at: "10:18", actor: "merged #469" },
],
runtime: "cloud",
agent: "claude-cloud-2",
sessionId: "s-qb-lead",
pr: "#469",
ci: "Green",
ciChecks: [
{ name: "orca-wrapper-guard (#458)", status: "pass", duration: "5s" },
{ name: "pnpm tc:web + vitest", status: "pass", duration: "38s" },
],
reviewSummary: "Cleanly extracted 14 components from Orca core into Quibo wrapper layer. Eval score 95/100.",
review: "Approved",
age: "4h",
costEur: "€0.74",
tokens: "152K",
evalScore: 95,
statusGroup: "Merged",
},
];

const FACTORY_COST_WEEKS: Record<OrgId, Record<TimeRange, CostWeek[]>> = {
lh: {
"7d": [
{ week: "Mon", eur: 3.1, tokensM: 1.0 },
{ week: "Tue", eur: 4.4, tokensM: 1.5 },
{ week: "Wed", eur: 2.9, tokensM: 0.9 },
{ week: "Thu", eur: 5.1, tokensM: 1.7 },
{ week: "Fri", eur: 3.8, tokensM: 1.3 },
],
"30d": [
{ week: "W47", eur: 14.2, tokensM: 4.8 },
{ week: "W48", eur: 18.6, tokensM: 6.1 },
{ week: "W49", eur: 16.4, tokensM: 5.4 },
{ week: "W50", eur: 22.9, tokensM: 7.6 },
{ week: "W51", eur: 19.3, tokensM: 6.4 },
],
all: [
{ week: "Oct", eur: 42.0, tokensM: 14.1 },
{ week: "Nov", eur: 68.5, tokensM: 22.8 },
{ week: "Dec", eur: 91.4, tokensM: 30.3 },
],
},
qb: {
"7d": [
{ week: "Mon", eur: 1.8, tokensM: 0.6 },
{ week: "Tue", eur: 2.6, tokensM: 0.9 },
{ week: "Wed", eur: 1.9, tokensM: 0.6 },
{ week: "Thu", eur: 2.4, tokensM: 0.8 },
{ week: "Fri", eur: 1.8, tokensM: 0.6 },
],
"30d": [
{ week: "W47", eur: 6.8, tokensM: 2.3 },
{ week: "W48", eur: 9.1, tokensM: 3.1 },
{ week: "W49", eur: 11.4, tokensM: 3.9 },
{ week: "W50", eur: 13.7, tokensM: 4.6 },
{ week: "W51", eur: 10.5, tokensM: 3.5 },
],
all: [
{ week: "Oct", eur: 18.2, tokensM: 6.1 },
{ week: "Nov", eur: 34.0, tokensM: 11.4 },
{ week: "Dec", eur: 51.5, tokensM: 17.4 },
],
},
};

const FACTORY_COST_AGENTS: Record<OrgId, CostAgentRow[]> = {
lh: [
{ agent: "worker-1 (Mac mini)", sessionId: "s-main-lh", runtime: "local", tickets: 9, tokens: "2.4M", eur: "€7.20" },
{ agent: "worker-2 (Mac mini)", sessionId: "s-main-lh", runtime: "local", tickets: 6, tokens: "1.9M", eur: "€5.80" },
{ agent: "claude-cloud-2", sessionId: "s-cloud-lh", runtime: "cloud", tickets: 5, tokens: "1.4M", eur: "€4.10" },
{ agent: "LH Lead Agent", sessionId: "s-lead-lh", runtime: "local", tickets: 12, tokens: "0.7M", eur: "€2.20" },
],
qb: [
{ agent: "quibo-lead (Mac mini)", sessionId: "s-qb-lead", runtime: "local", tickets: 7, tokens: "1.5M", eur: "€4.50" },
{ agent: "claude-cloud-1", sessionId: "s-cloud-qb", runtime: "cloud", tickets: 5, tokens: "1.2M", eur: "€3.60" },
{ agent: "claude-cloud-2", sessionId: "s-cloud-qb", runtime: "cloud", tickets: 3, tokens: "0.8M", eur: "€2.40" },
],
};

const FACTORY_EXPENSIVE: ExpensiveTicket[] = [
{ id: "ET-3570", org: "lh", title: "Audit roles & migrate users off Super Admin", agent: "worker-1", tokens: "412K", eur: "€2.05", rounds: 3 },
{ id: "ET-3541", org: "lh", title: "Trial wording & renewal banner (C19 / C20)", agent: "worker-1", tokens: "285K", eur: "€1.42", rounds: 2 },
{ id: "ET-3562", org: "lh", title: "Hero Universe challenge leaderboard", agent: "claude-cloud-2", tokens: "238K", eur: "€1.18", rounds: 1 },
{ id: "Q-434", org: "qb", title: "Branding overlay & undo bulk Orca->Quibo rename", agent: "quibo-lead", tokens: "310K", eur: "€1.54", rounds: 2 },
{ id: "Q-444", org: "qb", title: "Factory view per org (4 tabs)", agent: "claude-cloud-1", tokens: "194K", eur: "€0.96", rounds: 1 },
{ id: "Q-435", org: "qb", title: "Move pre-wrap Quibo logic out of 14 components", agent: "claude-cloud-2", tokens: "152K", eur: "€0.74", rounds: 1 },
];

const FACTORY_EVALS: EvalRow[] = [
{ id: "ET-3570", org: "lh", title: "Audit roles & migrate users off Super Admin", score: 84, ciFirstPass: false, reviewRounds: 3, reverted: false, specAdherence: 92, agent: "worker-1" },
{ id: "ET-3541", org: "lh", title: "Trial wording & renewal banner (C19 / C20)", score: 94, ciFirstPass: true, reviewRounds: 1, reverted: false, specAdherence: 97, agent: "worker-1" },
{ id: "ET-3562", org: "lh", title: "Hero Universe challenge leaderboard", score: 91, ciFirstPass: true, reviewRounds: 1, reverted: false, specAdherence: 94, agent: "claude-cloud-2" },
{ id: "ET-3588", org: "lh", title: "Auth E2E — password-reset social login callback", score: 61, ciFirstPass: false, reviewRounds: 4, reverted: true, specAdherence: 70, agent: "worker-2" },
{ id: "Q-435", org: "qb", title: "Move pre-wrap Quibo logic out of 14 Orca components", score: 95, ciFirstPass: true, reviewRounds: 1, reverted: false, specAdherence: 97, agent: "claude-cloud-2" },
{ id: "Q-434", org: "qb", title: "Branding overlay & undo bulk Orca->Quibo rename", score: 88, ciFirstPass: true, reviewRounds: 2, reverted: false, specAdherence: 90, agent: "quibo-lead" },
{ id: "Q-441", org: "qb", title: "Show Local vs Claude Cloud sessions in Agents view", score: 68, ciFirstPass: false, reviewRounds: 3, reverted: false, specAdherence: 76, agent: "claude-cloud-3" },
];

const FACTORY_EVAL_TREND: Record<OrgId, Record<TimeRange, EvalTrendPoint[]>> = {
lh: {
"7d": [
{ week: "Mon", score: 84 },
{ week: "Tue", score: 86 },
{ week: "Wed", score: 85 },
{ week: "Thu", score: 89 },
{ week: "Fri", score: 91 },
],
"30d": [
{ week: "W47", score: 74 },
{ week: "W48", score: 78 },
{ week: "W49", score: 81 },
{ week: "W50", score: 85 },
{ week: "W51", score: 88 },
],
all: [
{ week: "Oct", score: 71 },
{ week: "Nov", score: 80 },
{ week: "Dec", score: 88 },
],
},
qb: {
"7d": [
{ week: "Mon", score: 86 },
{ week: "Tue", score: 88 },
{ week: "Wed", score: 90 },
{ week: "Thu", score: 92 },
{ week: "Fri", score: 93 },
],
"30d": [
{ week: "W47", score: 76 },
{ week: "W48", score: 80 },
{ week: "W49", score: 84 },
{ week: "W50", score: 87 },
{ week: "W51", score: 91 },
],
all: [
{ week: "Oct", score: 74 },
{ week: "Nov", score: 83 },
{ week: "Dec", score: 91 },
],
},
};

const FACTORY_WEAK_PROMPTS: Record<OrgId, WeakPromptRow[]> = {
lh: [
{ prompt: "roles/e2e-tester.md", avgScore: 66, issue: "Retries flaky auth selectors without capturing trace", runs: 8 },
{ prompt: "workflows/bugfix-fast.yaml", avgScore: 71, issue: "Skips edge-case unit test when diff < 25 lines", runs: 11 },
],
qb: [
{ prompt: "roles/smoke-runner.md", avgScore: 70, issue: "Occasionally polls CDP port before renderer target ready", runs: 6 },
{ prompt: "workflows/orca-wrap-refactor.yaml", avgScore: 77, issue: "Over-edits locale strings unless allowlist is passed", runs: 5 },
],
};

type DrawerTab = "overview" | "changes" | "links" | "preview";
type SeqRow = { from: string; to: string; label?: string; reply?: boolean } | { note: string; over?: string };
interface ChangeFile { path: string; area: "Frontend" | "Backend" | "Database" | "Tests"; add: number; del: number }
interface TicketChanges { filesSummary: string; files: ChangeFile[]; seqSummary: string; actors: { id: string; label: string }[]; seq: SeqRow[]; baSummary: string; before: string[]; after: string[] }
interface TicketLink { kind: string; icon: string; label: string; href?: string; internal?: boolean }

const REPO_OF: Record<string, string> = {
"ET-3541": "Learning-Heroes/lh-universe",
"ET-3562": "Learning-Heroes/lh-universe",
"ET-3549": "Learning-Heroes/lh-universe",
"ET-3588": "Learning-Heroes/learning-heroes-ai",
"ET-3570": "Learning-Heroes/learning-heroes-ai",
};
const WORKTREE_PORT: Record<string, number> = { "ET-3570": 5102, "ET-3541": 5103, "ET-3588": 5104, "ET-3562": 5105, "ET-3549": 5106, "Q-435": 5110, "Q-434": 5111, "Q-444": 5112, "Q-441": 5113 };
const NOW_DOING: Record<string, string> = {
"ET-3549": "writing RecommendedRow.tsx empty-history fallback",
"Q-444": "running pnpm tc:web after adding QuiboFactoryView tabs",
};
const STREAM: Record<string, string[]> = {
"ET-3549": [
"$ claude --worktree wt/et-3549-recs (worker-3 · Mac mini)",
"● Read src/features/universe/home/Feed.tsx",
"● Edit src/features/universe/home/RecommendedRow.tsx (+48)",
"● Edit src/features/universe/home/ProgramCard.tsx (+6 -2)",
"$ pnpm vitest RecommendedRow --run",
"  ✓ renders 6 personalized cards (31ms)",
"  ✓ falls back to popular programs when history empty (12ms)",
"$ pnpm tc:web",
"  ✓ 0 type errors",
"● Edit src/features/universe/home/RecommendedRow.module.css (+22)",
"● Hot reload -> http://omars-mac-mini.tailef53cb.ts.net:5106",
"$ git commit -m \"ET-3549: Recomendado para ti row\"",
],
"Q-444": [
"☁ claude cloud session_019a4e10 (claude-cloud-1)",
"● Read src/renderer/src/components/quibo-shell/QuiboSidebar.tsx",
"● Edit quibo-shell/QuiboFactoryView.tsx (+210)",
"● Edit quibo-shell/QuiboSidebar.tsx (+14 -2)",
"$ pnpm tc:web",
"  ✓ 0 type errors",
"$ pnpm vitest QuiboFactoryView --run",
"  ✓ switches Pipeline / Costs / Self-evals / Health tabs",
"$ node scripts/check-orca-boundary.mjs",
"  ✓ 0 Orca core files touched (guard #458)",
"$ git push origin claude/q-444-factory",
],
default: ["● Agent working…", "$ pnpm test --run", "  ✓ passing"],
};

const CHANGES: Record<string, TicketChanges> = {
"ET-3541": {
filesSummary: "5 files: two checkout UI components, demo pricing API, seed data and a new E2E spec.",
files: [
{ path: "checkout/TrialWording.tsx", area: "Frontend", add: 42, del: 11 },
{ path: "billing/RenewalBanner.tsx", area: "Frontend", add: 36, del: 4 },
{ path: "api/pricing/demo-pricing.ts", area: "Backend", add: 18, del: 6 },
{ path: "seed/demo-pricings.ts", area: "Database", add: 6, del: 2 },
{ path: "e2e/checkout-c19-c20.spec.ts", area: "Tests", add: 64, del: 0 },
],
seqSummary: "Checkout now reads trial_days from pricing and renders C19 copy and the C20 renewal banner.",
actors: [{ id: "user", label: "Student" }, { id: "ui", label: "Checkout UI" }, { id: "api", label: "Pricing API" }, { id: "db", label: "Postgres" }],
seq: [
{ from: "user", to: "ui", label: "Open checkout (trial plan)" },
{ from: "ui", to: "api", label: "GET /pricing?plan=trial" },
{ from: "api", to: "db", label: "read trial_days" },
{ from: "db", to: "api", label: "7", reply: true },
{ from: "api", to: "ui", label: "price + trial_days", reply: true },
{ note: "C19: 'Prueba 7 días gratis'", over: "ui" },
{ from: "ui", to: "user", label: "C20 renewal banner with date", reply: true },
],
baSummary: "Before, checkout ignored the trial; after, wording and renewal date come from pricing.",
before: ["Checkout shows plain price", "No trial wording", "Renewal date hidden"],
after: ["Checkout reads trial_days", "C19 trial wording", "C20 renewal banner + date"],
},
"ET-3588": {
filesSummary: "4 files: reset callback page, auth callback handler, provider config and auth E2E spec.",
files: [
{ path: "app/auth/reset/callback/page.tsx", area: "Frontend", add: 28, del: 15 },
{ path: "api/auth/callback.ts", area: "Backend", add: 47, del: 22 },
{ path: "lib/auth/providers.ts", area: "Backend", add: 12, del: 3 },
{ path: "e2e/auth.spec.ts", area: "Tests", add: 55, del: 9 },
],
seqSummary: "The OAuth state now carries the reset intent, so social login returns to the new-password page.",
actors: [{ id: "user", label: "User" }, { id: "app", label: "Web app" }, { id: "api", label: "Auth API" }, { id: "idp", label: "Google / Facebook" }],
seq: [
{ from: "user", to: "app", label: "Open password-reset link" },
{ from: "app", to: "api", label: "GET /auth/callback?provider=google" },
{ from: "api", to: "idp", label: "exchange code" },
{ from: "idp", to: "api", label: "id_token", reply: true },
{ note: "Fix: keep reset intent in OAuth state", over: "api" },
{ from: "api", to: "app", label: "302 /reset/new-password (was /login)", reply: true },
],
baSummary: "Before, the social provider overwrote the reset intent; after, the redirect respects it.",
before: ["Reset link -> callback", "Provider overrides intent", "Redirect to /login (bug)"],
after: ["Reset link -> callback", "State keeps reset intent", "Redirect to new password"],
},
"Q-444": {
filesSummary: "6 files, all Quibo-owned: new Factory view, sidebar entry, usage recorder, migration and tests.",
files: [
{ path: "quibo-shell/QuiboFactoryView.tsx", area: "Frontend", add: 210, del: 0 },
{ path: "quibo-shell/QuiboSidebar.tsx", area: "Frontend", add: 14, del: 2 },
{ path: "quibo-engine/usage-recorder.ts", area: "Backend", add: 66, del: 0 },
{ path: "migrations/0012_session_usage.sql", area: "Database", add: 22, del: 0 },
{ path: "QuiboFactoryView.test.tsx", area: "Tests", add: 95, del: 0 },
],
seqSummary: "Clicking Factory asks the engine for pipeline rows plus per-session usage stored in Postgres.",
actors: [{ id: "omar", label: "Omar" }, { id: "shell", label: "Quibo shell" }, { id: "engine", label: "quibo-engine" }, { id: "pg", label: "Postgres" }],
seq: [
{ from: "omar", to: "shell", label: "Click Factory" },
{ from: "shell", to: "engine", label: "factory.pipeline(org)" },
{ from: "engine", to: "pg", label: "tickets + session_usage" },
{ from: "pg", to: "engine", label: "rows", reply: true },
{ from: "engine", to: "shell", label: "pipeline + costs", reply: true },
{ note: "0 Orca files touched (guard #458)", over: "shell" },
],
baSummary: "Before, the pipeline lived in a side panel; after, it is a full Factory view per org.",
before: ["Pipeline in right sidebar panel", "No cost per ticket"],
after: ["Factory view in main area", "Pipeline · Costs · Self-evals · Health"],
},
"Q-441": {
filesSummary: "3 files: Agents view badge, cloud session poller and its test (currently timing out).",
files: [
{ path: "quibo-shell/QuiboAgentsView.tsx", area: "Frontend", add: 58, del: 6 },
{ path: "quibo-engine/cloud-session-poller.ts", area: "Backend", add: 74, del: 0 },
{ path: "QuiboAgentsView.test.tsx", area: "Tests", add: 41, del: 2 },
],
seqSummary: "The poller lists claude/* branches every 30s and links each cloud session to its ticket.",
actors: [{ id: "poller", label: "Poller" }, { id: "gh", label: "GitHub" }, { id: "engine", label: "quibo-engine" }, { id: "ui", label: "Agents view" }],
seq: [
{ from: "poller", to: "gh", label: "git ls-remote claude/*" },
{ from: "gh", to: "poller", label: "branches", reply: true },
{ from: "poller", to: "engine", label: "link session -> ticket" },
{ from: "engine", to: "ui", label: "Cloud badge + teleport" },
{ note: "Test fails: fake 30s timer not advanced", over: "poller" },
],
baSummary: "Before, cloud sessions were invisible; after, each shows as Cloud with a teleport action.",
before: ["Only local sessions listed", "Cloud work seen via PR only"],
after: ["Local + Cloud badge", "claude.ai/code link + Teleport"],
},
};

function repoOf(r: PipelineRow): string {
return r.org === "qb" ? "omarjesusperezortiz/quibo" : REPO_OF[r.id] || "Learning-Heroes/learning-heroes-ai";
}
function branchOf(r: PipelineRow): string {
return (r.runtime === "cloud" ? "claude/" : r.kind === "bugfix" ? "fix/" : r.kind === "chore" ? "chore/" : "feat/") + r.id.toLowerCase();
}
function prUrl(r: PipelineRow): string {
return "https://github.com/" + repoOf(r) + "/pull/" + r.pr.replace("#", "");
}
function linksOf(r: PipelineRow, cloudUrl?: string): TicketLink[] {
const repo = repoOf(r);
const out: TicketLink[] = [];
out.push(
r.org === "lh"
? { kind: "source", icon: "N", label: "Notion card", href: "https://www.notion.so/learningheroes/" + r.id + "-sample" }
: { kind: "source", icon: "#", label: "GitHub issue", href: "https://github.com/" + repo + "/issues?q=" + r.id }
);
out.push({ kind: "spec", icon: "§", label: "Spec doc", href: r.org === "lh" ? "https://www.notion.so/learningheroes/" + r.id + "-spec-sample" : "https://github.com/" + repo + "/blob/main/docs/quibo/specs/" + r.id + ".md" });
out.push({ kind: "branch", icon: "⎇", label: branchOf(r), href: "https://github.com/" + repo + "/tree/" + branchOf(r) });
if (r.pr !== "—") {
out.push({ kind: "pr", icon: "PR", label: "PR " + r.pr, href: prUrl(r) });
out.push({ kind: "ci", icon: "CI", label: "CI run", href: prUrl(r) + "/checks" });
}
out.push(
r.org === "lh" && r.pr !== "—"
? { kind: "preview", icon: "▶", label: "Staging preview", href: "https://pr-" + r.pr.replace("#", "") + ".staging.learningheroes.com" }
: { kind: "preview", icon: "▶", label: "Dev preview", href: "http://omars-mac-mini.tailef53cb.ts.net:" + (WORKTREE_PORT[r.id] || 5100) }
);
if (r.runtime === "local") out.push({ kind: "terminal", icon: ">_", label: "Terminal session", internal: true });
else out.push({ kind: "cloud", icon: "☁", label: "Cloud session", href: cloudUrl || "https://claude.ai/code" });
return out;
}
function changesOf(r: PipelineRow): TicketChanges {
const c = CHANGES[r.id];
if (c) return c;
return {
filesSummary: "Sample diff for " + r.id + ": implementation plus tests.",
files: [
{ path: "src/" + r.id.toLowerCase() + "/index.ts", area: "Backend", add: 34, del: 8 },
{ path: "src/" + r.id.toLowerCase() + "/View.tsx", area: "Frontend", add: 51, del: 12 },
{ path: "tests/" + r.id.toLowerCase() + ".spec.ts", area: "Tests", add: 40, del: 0 },
],
seqSummary: "Main flow touched by " + r.id + ".",
actors: [{ id: "user", label: "User" }, { id: "ui", label: "UI" }, { id: "api", label: "API" }],
seq: [
{ from: "user", to: "ui", label: "Trigger feature" },
{ from: "ui", to: "api", label: "request" },
{ from: "api", to: "ui", label: "response", reply: true },
],
baSummary: "Behaviour before and after " + r.id + ".",
before: ["Previous behaviour"],
after: [r.title],
};
}
function mermaidOf(c: TicketChanges): string {
const areas = Array.from(new Set(c.files.map((f) => f.area)));
const files = "flowchart LR\n" + areas.map((a) => "  subgraph " + a + "\n" + c.files.filter((f) => f.area === a).map((f, i) => "    " + a.slice(0, 2) + i + "[\"" + f.path + " +" + f.add + " -" + f.del + "\"]").join("\n") + "\n  end").join("\n");
const seq = "sequenceDiagram\n" + c.seq.map((m) => ("note" in m ? "  Note over " + (m.over || "") + ": " + m.note : "  " + m.from + (m.reply ? "-->>" : "->>") + m.to + ": " + (m.label || ""))).join("\n");
const ba = "flowchart LR\n  subgraph Before\n" + c.before.map((s, i) => "    B" + i + "[\"" + s + "\"]").join("\n") + "\n  end\n  subgraph After\n" + c.after.map((s, i) => "    A" + i + "[\"" + s + "\"]").join("\n") + "\n  end";
return files + "\n\n" + seq + "\n\n" + ba;
}

type SourceId = "github" | "gitlab" | "linear" | "jira" | "notion";
// Same set and order as Orca's task page (task-page-localized-options.tsx): GitHub, GitLab, Linear, Jira, Notion
const SOURCE_LABEL: Record<SourceId, string> = { github: "GitHub", gitlab: "GitLab", linear: "Linear", jira: "Jira", notion: "Notion" };
const SOURCE_ORDER: SourceId[] = ["github", "gitlab", "linear", "jira", "notion"];
const ORG_SOURCES: Record<OrgId, SourceId[]> = { lh: ["notion", "github"], qb: ["github"] };
function srcOfTask(tk: TaskItem): SourceId { return tk.org === "qb" ? "github" : "notion"; }
function SourceIcon({ id, size = 14 }: { id: SourceId; size?: number }) {
if (id === "github") return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" /><path d="M9 18c-4.51 2-5-2-5-2" /></svg>;
if (id === "gitlab") return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z" /></svg>;
if (id === "linear") return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.020 12.020 0 0 1-9.824-9.824Z" /></svg>;
if (id === "jira") return <svg width={size} height={size} viewBox="0 -30.63 255.324 285.96" fill="currentColor" aria-hidden><path d="M244.658 0H121.707a55.502 55.502 0 0 0 55.502 55.502h22.649V77.37c.02 30.625 24.841 55.447 55.466 55.467V10.666C255.324 4.777 250.55 0 244.658 0z" /><path d="M183.822 61.262H60.872c.019 30.625 24.84 55.447 55.466 55.467h22.649v21.938c.039 30.625 24.877 55.43 55.502 55.43V71.93c0-5.891-4.776-10.667-10.667-10.667z" /><path d="M122.951 122.489H0c0 30.653 24.85 55.502 55.502 55.502h22.72v21.867c.02 30.597 24.798 55.408 55.396 55.466V133.156c0-5.891-4.776-10.667-10.667-10.667z" /></svg>;
return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path fillRule="evenodd" d="M4 2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 2v16h16V4H4zm3 3h2.6l4.9 7V7H17v10h-2.6l-4.9-7v7H7V7z" /></svg>;
}
type MiniSpec = { side: string[]; main: string[]; hl?: string[] };
type PropOption = { k: "A" | "B" | "C"; title: string; pro: string; con: string; mock: MiniSpec; preview?: string; previewLabel?: string };
type Proposal = { id: string; q: string; desc?: string; rec: "A" | "B" | "C"; opts: PropOption[] };
const PROPOSALS: Proposal[] = [
{ id: "D1", q: "Main design: Model v2 vs Model v3 (Slack-style)", desc: "Choose which layout becomes the primary Quibo design.", rec: "B", opts: [
{ k: "A", title: "Model v2 — Full sidebar & Orca settings", pro: "All sections visible at once; familiar Orca layout.", con: "Longer sidebar; org and personal settings mixed in one page.", preview: "model-v2", previewLabel: "Preview Model v2 →", mock: { side: ["Learning Heroes", "AGENTS · Lead", "Home · Needs you", "Tickets · Pipeline", "Apps · Automations"], main: ["Full sidebar always open", "Settings = full-page view"], hl: ["Learning Heroes"] } },
{ k: "B", title: "Model v3 — Slack-style org header & minimized sidebar", pro: "Clean org dropdown + status chips, personal avatar menu, calmer sidebar.", con: "Secondary views (Runs, Automations, Quotas) tucked under More.", preview: "model-v3", previewLabel: "Preview Model v3 →", mock: { side: ["Learning Heroes ▾", "[Notion] [2 apps]", "AGENTS · Lead", "Home · Tickets", "▸ More · (O) Omar"], main: ["Org dropdown + Personal menu", "Settings = centered modal"], hl: ["Learning Heroes ▾", "▸ More · (O) Omar"] } },
] },
{ id: "D2", q: "Settings: full page (Orca) vs Slack-style modal", desc: "Both keep Orca's real settings sidebar groups and a separate Org settings group.", rec: "B", opts: [
{ k: "A", title: "Full-page Orca settings (Model v2)", pro: "Matches native Orca 1:1; lots of horizontal room.", con: "Replaces the main app view while you check a quick setting.", preview: "settings-v2", previewLabel: "Preview full-page settings →", mock: { side: ["← Back to app", "ORGANIZATION", "AGENTS · AI Provider…", "CONNECTIONS · Remote…"], main: ["Full-page settings pane", "Org rail stays visible on left"], hl: ["AGENTS · AI Provider…"] } },
{ k: "B", title: "Slack-style centered modal (Model v3)", pro: "App stays visible behind; Esc or ✕ returns instantly; same Orca + Org groups inside.", con: "Slightly narrower pane inside the centered overlay.", preview: "settings-v3-personal", previewLabel: "Preview settings modal →", mock: { side: ["[App dimmed behind]"], main: ["┌ Settings Modal (✕) ───────┐", "│ Org + Orca nav │ Content  │", "└───────────────────────────┘"], hl: ["┌ Settings Modal (✕) ───────┐"] } },
] },
{ id: "D3", q: "Sign-in & identity: per org vs one Quibo account", desc: "Do you sign in to each organization with its own email (Slack-style), or once to Quibo with linked org identities?", rec: "A", opts: [
{ k: "A", title: "Slack-style — sign in per org (own email & provider)", pro: "Each org in the rail is its own session (LH = company email + company Claude; Quibo = personal email + personal Claude). App preferences stay local with no login.", con: "You sign in once per org when adding it via + in the rail.", preview: "signin-org", previewLabel: "Preview org sign-in →", mock: { side: ["QB · personal gmail", "LH · company email", "+ Sign in to org"], main: ["Signed in to LH as", "you@learningheroes.com", "Sign out of this org"], hl: ["+ Sign in to org", "you@learningheroes.com"] } },
{ k: "B", title: "One Quibo account + linked org identities (GitHub-style)", pro: "Single login for the whole app; manage every org email & AI provider from one Account page.", con: "Needs a central Quibo account; blurs personal vs company session boundary.", preview: "account-b", previewLabel: "Preview Option B account →", mock: { side: ["Quibo account", "1 login (personal)", "Linked orgs: LH, QB"], main: ["Your identity in LH:", "you@learningheroes.com", "[Change email / Claude]"], hl: ["Your identity in LH:"] } },
] },
{ id: "D4", q: "Name for the factory view (Board · Runs · Costs · Self-evals · Health)", desc: "Tasks (tickets) and the factory view stay separate. Pick the clearest sidebar name for the factory view.", rec: "A", opts: [
{ k: "A", title: "Pipeline", pro: "Clearly separate from Tasks (tickets) and Org settings › Workflows; fits Board, Runs, Costs, Self-evals and Health.", con: "Slightly technical for non-dev stakeholders.", preview: "name-pipeline", previewLabel: "Preview as Pipeline →", mock: { side: ["Home · Needs you", "Tasks · Pipeline", "Agents · Apps · More"], main: ["Pipeline · Learning Heroes", "[Board] [Runs] [Costs] [Self-evals] [Health]"], hl: ["Tasks · Pipeline", "Pipeline · Learning Heroes"] } },
{ k: "B", title: "Workflows", pro: "Familiar automation vocabulary.", con: "Collides with Org settings › Workflows (which edits the org's step definitions).", preview: "name-workflows", previewLabel: "Preview as Workflows →", mock: { side: ["Home · Needs you", "Tasks · Workflows", "Org settings › Workflows ⚠"], main: ["Workflows · Learning Heroes", "[Board] [Runs] [Costs] [Self-evals] [Health]"], hl: ["Tasks · Workflows", "Org settings › Workflows ⚠"] } },
{ k: "C", title: "Runs", pro: "Highlights live agent executions.", con: "Feels narrow for Costs, Self-evals and Health sub-tabs.", preview: "name-runs", previewLabel: "Preview as Runs →", mock: { side: ["Home · Needs you", "Tasks · Runs", "Agents · Apps · More"], main: ["Runs · Learning Heroes", "[Board] [Runs] [Costs] [Self-evals] [Health]"], hl: ["Tasks · Runs", "Runs · Learning Heroes"] } },
] },
{ id: "D6", q: "Onboarding order", desc: "Repos come from connecting GitHub first, and Slack is optional chat (not a ticket source).", rec: "A", opts: [
{ k: "A", title: "Sign in → Org → Code (GitHub) → Pick repos → Tickets (Notion) → Chat (opt.) → Done", pro: "Repos populate naturally right after GitHub; clear separation of code, tickets and optional Slack.", con: "One extra step compared to minimal setup.", preview: "ob-connectors", previewLabel: "Preview Connectors step →", mock: { side: ["1. Sign in · 2. Org", "3. Code (GitHub)", "4. Pick repos as apps"], main: ["5. Tickets (Notion/Jira/Linear)", "6. Chat (Slack, optional) → Done"], hl: ["3. Code (GitHub)", "4. Pick repos as apps"] } },
{ k: "B", title: "Sign in → Org → Ticket source → Code → Repos → Done", pro: "Connects the sprint board early.", con: "Still has to wait for GitHub before picking repos.", preview: "ob-repos", previewLabel: "Preview Import repos →", mock: { side: ["1. Sign in · 2. Org", "3. Tickets (Notion)", "4. Code (GitHub)"], main: ["5. Pick repos as apps → Done"], hl: ["5. Pick repos as apps → Done"] } },
{ k: "C", title: "Minimal: Sign in → GitHub → Pick repos → Done (rest in Org settings)", pro: "Fastest path to seeing PRs and agents running.", con: "Notion sync and Slack have to be configured later in Org settings.", preview: "ob-repos", previewLabel: "Preview Import repos →", mock: { side: ["1. Sign in", "2. Connect GitHub", "3. Pick repos → Done"], main: ["Notion & Slack added later", "in Org settings › Integrations"], hl: ["2. Connect GitHub", "3. Pick repos → Done"] } },
] },
{ id: "D7", q: "Agents view layout", desc: "Same information as before, decluttered into a scannable Orca-style layout.", rec: "A", opts: [
{ k: "A", title: "Two sections: Your agents + Working on tickets (collapsed rows)", pro: "Cleanest scan; standing agents on top, ticket workers grouped by ticket below; detail opens only on click.", con: "One click needed to inspect terminal logs.", preview: "agents-a", previewLabel: "Preview Layout A →", mock: { side: ["YOUR AGENTS", "● Lead · Architect · Security", "WORKING ON TICKETS"], main: ["▾ ET-3601 (2 agents) · Dev", "▸ ET-3541 (1 agent) · Gate", "[Click any row for detail]"], hl: ["YOUR AGENTS", "▾ ET-3601 (2 agents) · Dev"] } },
{ k: "B", title: "Orca-style master / detail (left grouped list, right live pane)", pro: "Instant terminal/chat + ticket + PR visibility on selection; mirrors Orca's native split.", con: "More dense on smaller viewports.", preview: "agents-b", previewLabel: "Preview Layout B →", mock: { side: ["YOUR AGENTS", "Lead · Security", "WORKING ON TICKETS", "ET-3601 · ET-3541"], main: ["Selected agent terminal / chat", "Linked ticket · PR #2251"], hl: ["Selected agent terminal / chat"] } },
{ k: "C", title: "Single list sorted by attention (Needs you → Working → Idle)", pro: "Surfaces blocked agents first; quick All / Standing / Ticket filter chips.", con: "Mixes standing agents and ticket workers in one list.", preview: "agents-c", previewLabel: "Preview Layout C →", mock: { side: ["[All] [Standing] [Ticket]"], main: ["⏳ Needs you: ET-3588 QA", "● Working: ET-3601 Dev · Architect", "○ Idle: Lead"], hl: ["⏳ Needs you: ET-3588 QA"] } },
] },
{ id: "D5", q: "Internal tickets (standing agent tasks)", desc: "Tasks assigned directly to Lead, Architect or Security that don't start from Notion.", rec: "A", opts: [
{ k: "A", title: "Same Tickets view with Internal badge (lighter flow, no Notion sync)", pro: "One place to track all work; filter by All / Notion / Internal; skips Notion sync.", con: "Mixes factory sprint tickets and internal tasks unless filtered.", preview: "tickets-internal", previewLabel: "Preview Internal ticket →", mock: { side: ["Tickets [All|Notion|Internal]", "+ New ticket"], main: ["[Notion] ET-3541 · Gate", "[Internal] QB-I-12 · Spec · Architect", "Delegated by Security"], hl: ["[Internal] QB-I-12 · Spec · Architect"] } },
{ k: "B", title: "Separate 'Internal' tab apart from Notion tickets", pro: "Keeps Notion sprint board strictly pure.", con: "Easy to forget internal agent tasks in a second tab.", preview: "tickets-unified", previewLabel: "Preview Tickets →", mock: { side: ["Tickets"], main: ["Tabs: [Notion sprint] [Internal (2)]", "Internal tasks live in tab 2"], hl: ["Tabs: [Notion sprint] [Internal (2)]"] } },
] },
{ id: "D8", q: "Machines: where they live", desc: "Orca has no global machine toggle in the header—hosts live in Settings › Remote hosts and per-bot Host pickers. Decide how Quibo scopes machines per org.", rec: "A", opts: [
{ k: "A", title: "Per-org Remote hosts + Tailscale-style online status (no header toggle)", pro: "Personal org can live on your laptop (1/1 online) while LH runs on 3–4 machines (2/3 online). Matches Orca's Host picker per agent/ticket.", con: "No 1-click machine filter in the top bar (not needed when each org has its own fleet).", preview: "d8-a", previewLabel: "Preview Org Remote hosts →", mock: { side: ["LH · ● 2/3 online", "Org › Remote hosts"], main: ["● Mac mini · Engine · online", "● MacBook · Worker · online", "○ Linux runner · offline (2h)"], hl: ["LH · ● 2/3 online", "● Mac mini · Engine · online"] } },
{ k: "B", title: "Orca's original placement unchanged (Connections › Remote hosts, filtered per org)", pro: "Zero structural change from upstream Orca; hosts stay under Connections.", con: "Less obvious that machines belong to the current organization.", preview: "d8-b", previewLabel: "Preview Orca Connections →", mock: { side: ["Settings › Connections", "  Remote hosts (LH)"], main: ["Filtered to current org", "No header toggle or rail badge"], hl: ["  Remote hosts (LH)"] } },
{ k: "C", title: "Compact header status chip + popover (read-only, no switching)", pro: "Quick glance at which org machines are online from any screen without cluttering the header with a switcher.", con: "Adds one extra chip to the top bar.", preview: "d8-c", previewLabel: "Preview Header popover →", mock: { side: ["Top bar: [● 2/3 machines ▾]"], main: ["Popover: LH machines", "● Mac mini · Engine", "● MacBook · ○ Linux runner"], hl: ["Top bar: [● 2/3 machines ▾]"] } },
] },
{ id: "D9", q: "Resource numbers (CPU / RAM)", desc: "Orca shows resource usage in the bottom status bar (toggleable in Appearance › Status bar), never in the top header.", rec: "A", opts: [
{ k: "A", title: "Orca's bottom status bar + clickable per-machine popover", pro: "Matches Orca: slim bottom status bar indicator (CPU %, RAM free) opens per-machine usage & RAM-pressure warning; toggleable in Appearance › Status bar; also shown per machine in Org › Remote hosts.", con: "Adds a small indicator to the bottom status bar (can be toggled off).", preview: "d9-a", previewLabel: "Preview status bar popover →", mock: { side: ["Bottom bar: [● CPU 85% · 23% RAM ▴]"], main: ["Popover: per-machine usage", "⚠ RAM pressure warning", "Toggle: Appearance › Status bar"], hl: ["Bottom bar: [● CPU 85% · 23% RAM ▴]"] } },
{ k: "B", title: "Warning pill only when under pressure (RAM free < 30%)", pro: "Invisible when healthy (Quibo laptop); alerts you only when a host is tight on RAM (LH Mac mini 23% free).", con: "Appears/disappears dynamically; no quick glance when healthy.", preview: "d9-b", previewLabel: "Preview pressure pill →", mock: { side: ["Top bar (only if RAM < 30%)"], main: ["[⚠ Mac mini · 23% RAM free]", "Hidden when healthy"], hl: ["[⚠ Mac mini · 23% RAM free]"] } },
{ k: "C", title: "Remove entirely (Pipeline › Health only)", pro: "Zero resource chrome anywhere in the shell; check capacity only inside Pipeline › Health.", con: "No ambient warning if a host runs low on RAM.", preview: "d9-c", previewLabel: "Preview Health-only →", mock: { side: ["Header & status bar: clean"], main: ["CPU / RAM only in:", "Pipeline › Health"], hl: ["Header & status bar: clean"] } },
] },
{ id: "D10", q: "Needs you: where approvals & alerts live", desc: "Home Control Room and Tasks already highlight red/attention tickets. Decide whether to drop the dedicated 'Needs you' sidebar item.", rec: "A", opts: [
{ k: "A", title: "Remove sidebar item; add top-bar notification bell + red state on tickets", pro: "Keeps sidebar minimalist like Orca; bell popover gathers approvals, stuck agents and failed CI from any screen.", con: "One click on the bell instead of a permanent sidebar tab.", preview: "d10-a", previewLabel: "Preview Bell popover →", mock: { side: ["Home · Tasks · Agents · Pipeline"], main: ["Top bar: [🔔 5] → popover", "Approvals · Stuck agents · Failed CI", "Red indicator on Tasks & Home"], hl: ["Top bar: [🔔 5] → popover"] } },
{ k: "B", title: "Remove sidebar item; add a 'Needs me' filter chip inside Tasks", pro: "Zero extra top-bar chrome; everything stays inside Tasks.", con: "Less visible when you are on Pipeline, Agents or Apps.", preview: "d10-b", previewLabel: "Preview Tasks chip →", mock: { side: ["Tasks"], main: ["[All] [Needs me (3)] [In progress]", "Filtered directly in Tasks list"], hl: ["[Needs me (3)]"] } },
{ k: "C", title: "Keep 'Needs you' in the sidebar", pro: "Always one click away with a permanent count.", con: "Duplicates Home Control Room and adds sidebar noise.", preview: "d10-c", previewLabel: "Preview Sidebar item →", mock: { side: ["Home", "! Needs you (3)", "Tasks"], main: ["Dedicated Needs you queue view"], hl: ["! Needs you (3)"] } },
] },
{ id: "D11", q: "Opening a ticket from Pipeline or Tasks", desc: "How ticket detail opens when you click a row in Pipeline or Tasks.", rec: "A", opts: [
{ k: "A", title: "Right-side overlay drawer (list never shrinks; Esc / ✕ to close)", pro: "Keeps every table column intact behind the drawer; fast to scan ticket after ticket.", con: "Covers the right edge of the table while open.", preview: "d11-a", previewLabel: "Preview Overlay drawer →", mock: { side: ["Full-width ticket table"], main: ["Overlay drawer slides from right →", "ET-3601 · Esc or ✕ to close"], hl: ["Overlay drawer slides from right →"] } },
{ k: "B", title: "Child / inner view with breadcrumb (Pipeline › ET-3601 · ← Back)", pro: "Maximum horizontal room for diffs, logs and phase timeline.", con: "Replaces the list until you press ← Back.", preview: "d11-b", previewLabel: "Preview Child view →", mock: { side: ["← Back · Pipeline › ET-3601"], main: ["Full-width ticket detail page", "Tabs: Overview · Changes · Preview"], hl: ["← Back · Pipeline › ET-3601"] } },
{ k: "C", title: "Orca's current split preview pane", pro: "Matches Orca's default split layout.", con: "Shrinks the table and hides PR / Review / Age columns.", preview: "d11-c", previewLabel: "Preview Split pane →", mock: { side: ["Narrowed list"], main: ["Side-by-side preview pane"], hl: ["Side-by-side preview pane"] } },
] },
{ id: "D12", q: "Secrets & environments (built on Orca's Project Secrets)", desc: "Orca already has per-project sealed secrets (Keychain, 1Password, AWS) & .env vars. Quibo extends this with Org secrets and per-environment overrides.", rec: "A", opts: [
{ k: "A", title: "Two levels: Org secrets + App secrets per environment (Dev / Staging / Prod)", pro: "Shared tokens (Notion, Slack, test accounts) live once at Org level; App secrets override per env with an 'overrides org' badge. Masked in DB/Keychain, never in git.", con: "Two places to check when debugging a variable (mitigated by inherited list + override badge).", preview: "d12-a", previewLabel: "Preview Org & App secrets →", mock: { side: ["Org › Secrets", "App › Settings › Secrets"], main: ["Org: NOTION_TOKEN · STRIPE_TEST_KEY", "App [Staging]: STRIPE_TEST_KEY [overrides org]"], hl: ["App [Staging]: STRIPE_TEST_KEY [overrides org]"] } },
{ k: "B", title: "App-only secrets (like upstream Orca + environment tabs)", pro: "Simple mental model: every secret lives inside its app.", con: "Forces duplicating Notion, Slack and shared test credentials across every app.", preview: "d12-b", previewLabel: "Preview App secrets →", mock: { side: ["App › Settings › Secrets"], main: ["Dev / Staging / Prod tabs", "No org-level inheritance"], hl: ["Dev / Staging / Prod tabs"] } },
{ k: "C", title: "Org-only secrets", pro: "One central vault per organization.", con: "Hard to separate Development, Staging and Production keys per repo.", preview: "d12-c", previewLabel: "Preview Org secrets →", mock: { side: ["Org › Secrets"], main: ["Flat org-wide secret list"], hl: ["Flat org-wide secret list"] } },
] },
{ id: "P7", q: "Agent memory & context", desc: "How persistent org agents (Lead, Architect, Security) keep context over time.", rec: "A", opts: [
{ k: "A", title: "Auto-compact + editable memory file", pro: "Chat feels endless; memory stays visible and editable in MEMORY.md.", con: "Summaries can drop minor details over very long runs.", preview: "agent-memory", previewLabel: "Preview agent memory →", mock: { side: ["Lead · chat", "Memory: auto-compact"], main: ["Summary of older turns", "MEMORY.md (12 notes · edit)", "Live messages…"], hl: ["MEMORY.md (12 notes · edit)"] } },
{ k: "B", title: "Sessions + long-term memory", pro: "Clean context per topic; memory carries over between sessions.", con: "You must remember to start a new session when switching topics.", preview: "agent-memory", previewLabel: "Preview agent chat →", mock: { side: ["Lead · sessions", "▸ Sprint 42", "▸ Pricing fix"], main: ["New session per topic", "Shared long-term notes"], hl: ["▸ Sprint 42"] } },
{ k: "C", title: "Stateless + memory file only", pro: "Cheapest and predictable on every message.", con: "No conversation flow; feels like one-off prompts.", preview: "agent-memory", previewLabel: "Preview agent chat →", mock: { side: ["Lead · stateless"], main: ["Each turn reads MEMORY.md", "No rolling chat history"], hl: ["Each turn reads MEMORY.md"] } },
] },
{ id: "P1", q: "Talking to agents", rec: "A", opts: [
{ k: "A", title: "Only the org Lead, pinned in sidebar", pro: "One conversation per org; simple mental model.", con: "Workers reachable only through Supervise.", mock: { side: ["● Lead · LH  2", "Home", "Needs you", "Agents"], main: ["Lead: 3 things wait on you", "You: start ET-3601", "Lead: worker created"], hl: ["● Lead · LH  2"] } },
{ k: "B", title: "Lead pinned + message any worker", pro: "Fast fixes without going through the Lead.", con: "Two places to give instructions; Lead may lose context.", mock: { side: ["● Lead · LH", "Workers", "▸ ET-3541  ✉", "▸ ET-3549  ✉"], main: ["To ET-3549: use Figma copy", "ET-3549: ok, updating", "Lead is notified"], hl: ["● Lead · LH", "▸ ET-3549  ✉"] } },
{ k: "C", title: "No lead, every agent is a chat", pro: "Like Orca today; no new concept.", con: "You do the routing; list grows with tickets.", mock: { side: ["Chats", "ET-3541", "ET-3549", "ET-3588", "ET-3562"], main: ["ET-3541: PR ready", "ET-3588: question", "…"], hl: ["ET-3549"] } },
] },
{ id: "P2", q: "Projects view", rec: "A", opts: [
{ k: "A", title: "Repo page: tickets, workers, free sessions", pro: "Everything about a repo in one place; Open terminal here.", con: "Another page to maintain.", mock: { side: ["PROJECTS", "lh-universe", "learning-heroes-ai"], main: ["Tickets 3 · Workers 2", "Free sessions 1", "[Open terminal here]"], hl: ["lh-universe"] } },
{ k: "B", title: "Project = filter on Pipeline/Agents", pro: "No new screen; reuses existing views.", con: "No overview; links and terminals hidden.", mock: { side: ["Pipeline", "Agents"], main: ["Project: [lh-universe ▾]", "ET-3541 · ET-3549 · ET-3562"], hl: ["Pipeline"] } },
{ k: "C", title: "Projects tree with nested tickets", pro: "See tickets without leaving the sidebar.", con: "Sidebar gets long and noisy.", mock: { side: ["▾ lh-universe", "  ET-3541", "  ET-3549", "▸ learning-heroes-ai"], main: ["ET-3549 detail"], hl: ["  ET-3549"] } },
] },
{ id: "P3", q: "Multi-project tickets", rec: "B", opts: [
{ k: "A", title: "One worker across all repos", pro: "Single context; easy cross-repo changes.", con: "Big worktree set; heavier on 16 GB Mac mini.", mock: { side: ["ET-3600"], main: ["worker-1", "  wt/lh-universe", "  wt/learning-heroes-ai"], hl: ["worker-1"] } },
{ k: "B", title: "One worker per repo, Lead coordinates", pro: "Small, isolated workers; one PR per repo.", con: "Lead must sync API contracts between them.", mock: { side: ["ET-3600"], main: ["Lead coordinates", "  worker-1 · lh-universe", "  worker-2 · learning-heroes-ai"], hl: ["Lead coordinates"] } },
{ k: "C", title: "Single repo; split into linked tickets", pro: "Simplest engine; matches 1 ticket = 1 PR.", con: "Manual splitting; links between tickets to track.", mock: { side: ["ET-3600a", "ET-3600b"], main: ["ET-3600a · lh-universe", "↔ linked", "ET-3600b · learning-heroes-ai"], hl: ["ET-3600a"] } },
] },
{ id: "P4", q: "Links", rec: "A", opts: [
{ k: "A", title: "Only inside ticket and project views", pro: "Links always in context; clean sidebar.", con: "Org-wide links (board, staging) need a project.", mock: { side: ["Home", "Pipeline"], main: ["ET-3541", "Links: PR · CI · Preview"], hl: [] } },
{ k: "B", title: "Sidebar LINKS section (current)", pro: "One click to board, GitHub, staging.", con: "Adds sidebar length; duplicates ticket links.", mock: { side: ["▾ LINKS", "Notion board ↗", "GitHub ↗", "Staging ↗"], main: ["…"], hl: ["▾ LINKS"] } },
{ k: "C", title: "Org header dropdown", pro: "Out of the way but always reachable.", con: "Less discoverable.", mock: { side: ["Learning Heroes ▾", "  Notion board ↗", "  GitHub ↗"], main: ["…"], hl: ["Learning Heroes ▾"] } },
] },
{ id: "P5", q: "Bots", rec: "B", opts: [
{ k: "A", title: "Own sidebar section (current)", pro: "Visible status at a glance.", con: "Rarely used; takes sidebar space.", mock: { side: ["▾ BOTS", "GitHub App ●", "Slack @quibo"], main: ["Bots view"], hl: ["▾ BOTS"] } },
{ k: "B", title: "Tab inside Automations", pro: "Automations decide when, bots deliver: one place.", con: "One more click to see bot status.", mock: { side: ["Automations"], main: ["[Triggers] [Bots]", "GitHub App · Active", "Slack · Próx."], hl: ["Automations"] } },
{ k: "C", title: "Inside Settings › Connectors", pro: "Setup lives with credentials.", con: "Feels like config, not a working part.", mock: { side: ["Settings", "Connectors"], main: ["GitHub · bot on", "Slack · chat & notifications"], hl: ["Connectors"] } },
] },
{ id: "P6", q: "Agents view organisation", rec: "C", opts: [
{ k: "A", title: "By status (current)", pro: "Shows what needs you first.", con: "Same project split across groups.", mock: { side: ["● WAITING ON YOU", "● RUNNING · MAC MINI", "● RUNNING · CLOUD"], main: ["terminal"], hl: ["● WAITING ON YOU"] } },
{ k: "B", title: "By project, then ticket", pro: "Matches how repos are organised.", con: "Waiting items are harder to spot.", mock: { side: ["▾ lh-universe", "  ET-3541", "▾ learning-heroes-ai", "  ET-3588"], main: ["terminal"], hl: ["▾ lh-universe"] } },
{ k: "C", title: "Workers vs Free sessions", pro: "Clear: Lead-made workers vs your own terminals.", con: "Needs the Lead concept (P1).", mock: { side: ["WORKERS", "  ET-3541 · Merge", "FREE SESSIONS", "  $ zsh · lh-universe"], main: ["Supervise"], hl: ["WORKERS"] } },
] },

];
function MiniMock({ m }: { m: MiniSpec }) {
const t = useGrokTheme();
return (
<div style={{ display: "flex", height: 108, border: "1px solid " + t.border.default, borderRadius: 6, overflow: "hidden", background: t.bg.base, fontSize: 9.5, fontFamily: "ui-monospace, monospace" }}>
<div style={{ width: "44%", borderRight: "1px solid " + t.border.subtle, background: t.bg.subtle, padding: 4, display: "flex", flexDirection: "column", gap: 2 }}>
{m.side.map((x, i) => <div key={i} style={{ padding: "1px 4px", borderRadius: 3, whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis", color: m.hl?.includes(x) ? t.text.primary : t.text.tertiary, background: m.hl?.includes(x) ? t.fill.secondary : "transparent" }}>{x}</div>)}
</div>
<div style={{ flex: 1, padding: 4, display: "flex", flexDirection: "column", gap: 3 }}>
{m.main.map((x, i) => <div key={i} style={{ padding: "2px 5px", borderRadius: 3, border: "1px solid " + t.border.subtle, color: t.text.secondary, whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis" }}>{x}</div>)}
</div>
</div>
);
}
type MvView = { k: "chat"; id: string } | { k: "tickets" } | { k: "ticket"; id: string } | { k: "agents" } | { k: "autos" } | { k: "conn" } | { k: "app"; id: string };
const MV_FLOW = ["Spec", "Dev", "Test", "Review", "Gate", "Merge", "Deploy"];
const MV_APPS = [
{ id: "herolabs-frontend", kind: "Monorepo · Next.js apps + UI kit", rules: ["Branch from develop: feat/<ticket>-<slug>", "PR into develop · squash merge", "Release branch release/x.y → main", "Required checks: lint, unit, e2e-smoke"], specs: "specs/frontend/<ticket>.md · Figma link required" },
{ id: "herolabs-backend", kind: "Monorepo · API + workers + migrations", rules: ["Branch from main: <ticket>/<slug>", "PR into main · merge commit", "Migrations need a Gate approval", "Required checks: unit, integration, migration-dry-run"], specs: "specs/backend/<ticket>.md · API contract (OpenAPI) required" },
];
type MvAgent = { role: string; app?: string; state: "done" | "running" | "waiting" | "pending"; line: string };
const MV_TICKETS: { id: string; title: string; phase: number; apps: string[]; agents: MvAgent[] }[] = [
{ id: "ET-3601", title: "Single-step 12-installment checkout + lead capture", phase: 1, apps: ["herolabs-frontend", "herolabs-backend"], agents: [
{ role: "Spec writer", state: "done", line: "Spec approved at Gate 1" },
{ role: "Dev", app: "herolabs-frontend", state: "running", line: "Editing checkout/Installments.tsx" },
{ role: "Dev", app: "herolabs-backend", state: "running", line: "Adding POST /leads (contract v2)" },
{ role: "Tester", state: "pending", line: "Starts when both devs finish" },
{ role: "Reviewer", state: "pending", line: "—" }] },
{ id: "ET-3541", title: "Trial wording & renewal banner (C19 / C20)", phase: 4, apps: ["herolabs-frontend"], agents: [
{ role: "Spec writer", state: "done", line: "Spec approved" }, { role: "Dev", app: "herolabs-frontend", state: "done", line: "PR #2251 opened" },
{ role: "Tester", state: "done", line: "C19, C20 PASS" }, { role: "Reviewer", state: "done", line: "Approved" }] },
{ id: "ET-3588", title: "Auth E2E — password-reset social login", phase: 2, apps: ["herolabs-backend"], agents: [
{ role: "Spec writer", state: "done", line: "Spec approved" }, { role: "Dev", app: "herolabs-backend", state: "done", line: "Fix pushed" },
{ role: "Tester", state: "waiting", line: "Asks: keep Google/Facebook login on reset?" }] },
];
type QAgent = { id: string; name: string; role: string; template: string; model: string; fullAccess: boolean; apps: string[]; shell: boolean; archived?: boolean; pinned?: boolean; responsibilities?: string[]; delegatesTo?: { to: string; when: string }[] };
type UnifiedTicket = {
  id: string;
  title: string;
  source: "notion" | "internal";
  stage: number; // index into MV_FLOW: 0 Spec, 1 Dev, 2 Test, 3 Review, 4 Gate, 5 Merge, 6 Deploy
  apps: string[];
  owner?: string;
  delegatedBy?: string;
  agents: { name: string; role: string; state: "running" | "done" | "waiting" | "pending"; line: string }[];
  prs: { num: number; repo: string; title: string; ci: "pass" | "running" | "fail"; review: "approved" | "requested" | "draft" | "changes"; add: number; del: number; author: string }[];
  summary: string;
};
type AppPR = {
  num: number;
  repo: string;
  title: string;
  branch: string;
  state: "open" | "merged" | "draft";
  review: "requested" | "approved" | "changes";
  ci: "pass" | "running" | "fail";
  ticketId: string;
  author: string;
  add: number;
  del: number;
  updated: string;
  files: string[];
};
const APP_PRS: AppPR[] = [
  { num: 2251, repo: "herolabs-frontend", title: "Trial wording & renewal banner (C19 / C20)", branch: "feat/et-3541-trial-wording", state: "open", review: "requested", ci: "pass", ticketId: "ET-3541", author: "Dev agent", add: 184, del: 42, updated: "12m ago", files: ["src/components/TrialBanner.tsx", "src/i18n/es.json", "e2e/trial-renewal.spec.ts"] },
  { num: 2254, repo: "herolabs-frontend", title: "12-installment checkout stepper + lead form", branch: "feat/et-3601-checkout", state: "open", review: "requested", ci: "running", ticketId: "ET-3601", author: "Dev agent", add: 412, del: 67, updated: "4m ago", files: ["src/pages/Checkout.tsx", "src/api/leads.ts"] },
  { num: 2248, repo: "herolabs-frontend", title: "Fix CSP headers for embedded payment iframe", branch: "sec/qb-i-14-csp", state: "merged", review: "approved", ci: "pass", ticketId: "QB-I-14", author: "Security", add: 29, del: 11, updated: "3h ago", files: ["next.config.mjs", "middleware.ts"] },
  { num: 1094, repo: "herolabs-backend", title: "POST /leads contract v2 + idempotency key", branch: "feat/et-3601-leads-v2", state: "open", review: "requested", ci: "pass", ticketId: "ET-3601", author: "Dev agent", add: 268, del: 31, updated: "7m ago", files: ["src/routes/leads.ts", "src/schemas/lead.ts", "tests/leads.test.ts"] },
  { num: 1092, repo: "herolabs-backend", title: "Password-reset social login rate limit & callback", branch: "fix/et-3588-auth-reset", state: "open", review: "changes", ci: "fail", ticketId: "ET-3588", author: "Dev agent", add: 95, del: 24, updated: "19m ago", files: ["src/auth/reset.ts", "e2e/auth-reset.spec.ts"] },
  { num: 1089, repo: "herolabs-backend", title: "Rotate staging webhook signing secret", branch: "sec/qb-i-14-webhook", state: "merged", review: "approved", ci: "pass", ticketId: "QB-I-14", author: "Security", add: 18, del: 9, updated: "Yesterday", files: ["src/webhooks/verify.ts"] },
  { num: 504, repo: "quibo", title: "Wrap Orca NewBotDialog & SettingsSidebar", branch: "feat/orca-dialog-wrap", state: "open", review: "requested", ci: "pass", ticketId: "Q-340", author: "Dev agent", add: 310, del: 145, updated: "22m ago", files: ["src/renderer/src/quibo/NewAgentHost.tsx"] },
  { num: 91, repo: "quibo-ops", title: "Nightly backup check before engine update", branch: "ops/db-backup-guard", state: "merged", review: "approved", ci: "pass", ticketId: "Q-338", author: "Lead", add: 64, del: 12, updated: "5h ago", files: ["scripts/update-engine.sh"] },
];
type OrgMachine = { id: string; name: string; online: boolean; role: "Engine host" | "Worker"; addr: string; cpu: string; ram: string; workers: string; lastSeen: string };
const ORG_MACHINES: Record<OrgId, OrgMachine[]> = {
  lh: [
    { id: "lh-mini", name: "Mac mini · LH Engine", online: true, role: "Engine host", addr: "100.110.82.11 · Tailscale", cpu: "85%", ram: "12.3 / 16 GB (23% free)", workers: "5 / 8", lastSeen: "Online now" },
    { id: "lh-mbp", name: "MacBook Pro · Omar", online: true, role: "Worker", addr: "100.110.82.19 · Tailscale", cpu: "22%", ram: "10.1 / 16 GB (37% free)", workers: "1 / 4", lastSeen: "Online now" },
    { id: "lh-lin", name: "Linux build runner", online: false, role: "Worker", addr: "100.110.82.44 · Tailscale", cpu: "—", ram: "—", workers: "0 / 8", lastSeen: "Last seen 2h ago" },
  ],
  qb: [
    { id: "qb-mbp", name: "MacBook Pro · Omar", online: true, role: "Engine host", addr: "This computer (local)", cpu: "34%", ram: "8.0 / 16 GB (50% free)", workers: "2 / 4", lastSeen: "Online now" },
  ],
};
const INITIAL_UNIFIED_TICKETS: UnifiedTicket[] = [
  { id: "ET-3601", title: "Single-step 12-installment checkout + lead capture", source: "notion", stage: 1, apps: ["herolabs-frontend", "herolabs-backend"], owner: "Lead", agents: [{ name: "Architect", role: "Spec", state: "done", line: "API contract v2 approved" }, { name: "Dev · FE", role: "Dev", state: "running", line: "Building checkout stepper" }, { name: "Dev · BE", role: "Dev", state: "running", line: "POST /leads idempotency" }, { name: "QA", role: "Test", state: "pending", line: "Starts after both PRs pass CI" }], prs: [{ num: 2254, repo: "herolabs-frontend", title: "12-installment checkout stepper + lead form", ci: "running", review: "requested", add: 412, del: 67, author: "Dev agent" }, { num: 1094, repo: "herolabs-backend", title: "POST /leads contract v2 + idempotency key", ci: "pass", review: "requested", add: 268, del: 31, author: "Dev agent" }], summary: "Multi-app Notion sprint ticket coordinated by Lead across frontend and backend." },
  { id: "ET-3541", title: "Trial wording & renewal banner (C19 / C20)", source: "notion", stage: 4, apps: ["herolabs-frontend"], owner: "Lead", agents: [{ name: "Dev · FE", role: "Dev", state: "done", line: "PR #2251 opened" }, { name: "QA", role: "Test", state: "done", line: "C19, C20 PASS" }, { name: "Reviewer", role: "Review", state: "waiting", line: "Waiting on Omar at Merge gate" }], prs: [{ num: 2251, repo: "herolabs-frontend", title: "Trial wording & renewal banner (C19 / C20)", ci: "pass", review: "requested", add: 184, del: 42, author: "Dev agent" }], summary: "Ready for human Merge gate approval." },
  { id: "ET-3588", title: "Auth E2E — password-reset social login", source: "notion", stage: 2, apps: ["herolabs-backend"], owner: "Lead", agents: [{ name: "Dev · BE", role: "Dev", state: "done", line: "Fix pushed to PR #1092" }, { name: "QA", role: "Test", state: "waiting", line: "Asks: keep Google/Facebook login on reset?" }], prs: [{ num: 1092, repo: "herolabs-backend", title: "Password-reset social login rate limit & callback", ci: "fail", review: "changes", add: 95, del: 24, author: "Dev agent" }], summary: "Blocked on human question about social login reset flow." },
  { id: "QB-I-12", title: "Redesign multi-tenant webhook architecture (FE ↔ BE)", source: "internal", stage: 0, apps: ["herolabs-frontend", "herolabs-backend"], owner: "Architect", delegatedBy: "Security", agents: [{ name: "Architect", role: "Owner", state: "running", line: "Drafting ADR-014 + signing boundary" }, { name: "Security", role: "Reviewer", state: "pending", line: "Will review HMAC & replay checks" }], prs: [], summary: "Internal ticket (no Notion sync). Delegated by Security when Omar asked for webhook architecture redesign." },
  { id: "QB-I-14", title: "Dependency & secret audit across herolabs repos", source: "internal", stage: 3, apps: ["herolabs-backend", "herolabs-frontend"], owner: "Security", agents: [{ name: "Security", role: "Owner", state: "running", line: "2 alerts patched; checking remaining CVE" }], prs: [{ num: 1089, repo: "herolabs-backend", title: "Rotate staging webhook signing secret", ci: "pass", review: "approved", add: 18, del: 9, author: "Security" }], summary: "Internal security audit ticket assigned directly to Security (lighter flow, no Notion sync)." },
];
const AGENT_TEMPLATES: Record<string, string> = {
Architect: "Owns system design, API contracts and cross-app decisions. Reviews specs before Dev starts.",
Security: "Watches dependencies, secrets and auth flows. Flags risky changes and proposes fixes.",
QA: "Designs test plans, keeps e2e suites healthy and checks acceptance criteria.",
Docs: "Keeps READMEs, ADRs and specs in sync with merged code.",
Blank: "",
};
const AGENT_MODELS = ["Claude Opus · lh-prod", "Claude Sonnet · lh-prod", "Claude Sonnet · personal"];
const INITIAL_QAGENTS: QAgent[] = [
{ id: "lead", name: "Lead", role: "Routes tickets, starts ticket agents and coordinates multi-app work. Your main point of contact.", template: "Lead", model: AGENT_MODELS[0], fullAccess: true, apps: [], shell: true, pinned: true, responsibilities: ["Triages Notion sprint tickets & starts factory workers", "Coordinates multi-app PRs and merge order", "Surfaces approvals in Needs you"], delegatesTo: [{ to: "Architect", when: "System design, specs & cross-app API contracts" }, { to: "Security", when: "Dependency alerts, secrets & auth audits" }] },
{ id: "architect", name: "Architect", role: AGENT_TEMPLATES.Architect, template: "Architect", model: AGENT_MODELS[0], fullAccess: true, apps: [], shell: true, responsibilities: ["Writes technical specs & ADRs before Dev starts", "Owns API contracts between frontend & backend", "Reviews structural refactors & DB migrations"], delegatesTo: [{ to: "Security", when: "Threat modeling, HMAC/auth & secret rotation" }, { to: "Lead", when: "Scheduling sprint execution & worker pools" }] },
{ id: "security", name: "Security", role: AGENT_TEMPLATES.Security, template: "Security", model: AGENT_MODELS[1], fullAccess: true, apps: [], shell: true, responsibilities: ["Audits dependencies, secrets & auth flows", "Flags risky PRs and missing rate limits", "Maintains staging/prod secret hygiene"], delegatesTo: [{ to: "Architect", when: "System design, schemas & cross-app architecture" }, { to: "Lead", when: "Sprint prioritization & worker routing" }] },
];
const AGENT_SUGG: Record<string, string[]> = {
Lead: ["3 items wait on you in Needs you — open them?", "ET-3601 touches 2 apps: sync the API contract now?", "ET-3588 tester has a question — answer it?"],
Architect: ["ET-3601 adds POST /leads without idempotency — update the spec?", "herolabs-frontend has 2 copies of the pricing client — consolidate?"],
Security: ["Security: 2 new dependency alerts in herolabs-backend, want a review?", "Password-reset flow in ET-3588 skips rate limiting — open a ticket?", "Rotate the staging webhook secret (90 days old)?"],
QA: ["e2e-smoke flaky 3/20 runs on checkout — quarantine and fix?", "ET-3541 has no test for C20 renewal — add one?"],
Docs: ["3 merged PRs changed the API without docs — draft updates?", "ADR missing for the leads table — write it?"],
Blank: ["Tell me what I should watch and I'll start suggesting things."],
};
type HarnessId = "claude" | "cursor" | "codex" | "opencode";
const HARNESS_LABEL: Record<HarnessId, string> = { claude: "Claude", cursor: "Cursor", codex: "Codex", opencode: "OpenCode" };
function HarnessIcon({ harness, size = 13 }: { harness: HarnessId; size?: number }) {
const t = useGrokTheme();
const style: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", color: t.text.secondary, flex: "none" };
if (harness === "claude") {
return (
<span title="Claude (Orca ClaudeIcon)" style={style}>
<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
<path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" />
</svg>
</span>
);
}
if (harness === "codex") {
return (
<span title="Codex (Orca OpenAIIcon)" style={style}>
<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
</svg>
</span>
);
}
if (harness === "opencode") {
return (
<span title="OpenCode (Orca OpenCodeIcon)" style={style}>
<svg width={size} height={size} viewBox="0 0 512 512" fill="none" aria-hidden="true">
<path d="M320 224V352H192V224H320Z" fill="currentColor" fillOpacity="0.28" />
<path fillRule="evenodd" clipRule="evenodd" d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z" fill="currentColor" />
</svg>
</span>
);
}
return (
<span title="Cursor" style={style}>
<svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
<path d="M3 1.5L13.5 7.5L8.2 8.7L6.5 14L3 1.5Z" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
</svg>
</span>
);
}
const AGENT_HARNESS: Record<string, HarnessId> = {
  lead: "claude",
  architect: "claude",
  security: "codex",
  "Dev worker": "claude",
  "API tester": "cursor",
  "E2E tester": "opencode",
  "Reviewer": "codex",
  "Architect": "claude",
  "Security": "codex",
  "Lead": "claude",
  "Gatekeeper": "claude",
  "Merge bot": "opencode",
  "Deployer": "cursor",
};
const harnessOf = (nameOrId: string): HarnessId => {
  if (AGENT_HARNESS[nameOrId]) return AGENT_HARNESS[nameOrId];
  const low = nameOrId.toLowerCase();
  if (low.includes("security") || low.includes("review") || low.includes("codex")) return "codex";
  if (low.includes("e2e") || low.includes("qa") || low.includes("opencode")) return "opencode";
  if (low.includes("cursor") || low.includes("front") || low.includes("api")) return "cursor";
  return "claude";
};
type SecretEntry = { key: string; value: string; provider: "Keychain" | "1Password" | "AWS" };
type SecretEnv = "Development" | "Staging" | "Production";
type WorkflowStepCfg = { id: string; name: string; agents: string[]; mode: "parallel" | "sequential" };
const INITIAL_WORKFLOW_STEPS: WorkflowStepCfg[] = [
  { id: "spec", name: "Spec", agents: ["Architect"], mode: "sequential" },
  { id: "dev", name: "Dev", agents: ["Dev worker"], mode: "sequential" },
  { id: "test", name: "Test", agents: ["API tester", "E2E tester"], mode: "parallel" },
  { id: "review", name: "Review", agents: ["Reviewer", "Security"], mode: "parallel" },
  { id: "gate", name: "Gate", agents: ["Gatekeeper"], mode: "sequential" },
  { id: "merge", name: "Merge", agents: ["Merge bot"], mode: "sequential" },
  { id: "deploy", name: "Deploy", agents: ["Deployer"], mode: "sequential" },
];
const WORKFLOW_AGENT_POOL = ["Architect", "Dev worker", "API tester", "E2E tester", "Reviewer", "Security", "QA", "Docs", "Perf tester"];
const INITIAL_ORG_SECRETS: SecretEntry[] = [
  { key: "NOTION_TOKEN", value: "ntn_live_98f2a4c71b0e", provider: "Keychain" },
  { key: "SLACK_BOT_TOKEN", value: "xoxb-719283-lh-quibo", provider: "1Password" },
  { key: "E2E_TEST_USER_EMAIL", value: "qa-bot@learningheroes.com", provider: "Keychain" },
  { key: "E2E_TEST_USER_PASSWORD", value: "lh_e2e_pass_2026!", provider: "1Password" },
  { key: "STRIPE_TEST_KEY", value: "sk_test_org_shared_4a9f", provider: "AWS" },
];
const INITIAL_APP_SECRETS: Record<SecretEnv, SecretEntry[]> = {
  Development: [
    { key: "DATABASE_URL", value: "postgres://localhost:5432/lh_dev", provider: "Keychain" },
    { key: "API_BASE_URL", value: "http://localhost:4000", provider: "Keychain" },
    { key: "STRIPE_TEST_KEY", value: "sk_test_app_dev_override_7c1", provider: "Keychain" },
  ],
  Staging: [
    { key: "DATABASE_URL", value: "postgres://staging-db.lh.internal/app", provider: "AWS" },
    { key: "API_BASE_URL", value: "https://api.staging.learningheroes.com", provider: "Keychain" },
    { key: "STRIPE_TEST_KEY", value: "sk_test_app_staging_9e2b", provider: "1Password" },
    { key: "JWT_SECRET", value: "jwt_stg_hmac_991a77c0", provider: "AWS" },
  ],
  Production: [
    { key: "DATABASE_URL", value: "postgres://prod-ro.lh.internal/app", provider: "AWS" },
    { key: "API_BASE_URL", value: "https://api.learningheroes.com", provider: "Keychain" },
    { key: "JWT_SECRET", value: "jwt_prod_hmac_sealed_01", provider: "AWS" },
  ],
};
function AgentAvatar({ name, size = 24 }: { name: string; size?: number }) {
const t = useGrokTheme();
return <span style={{ width: size, height: size, borderRadius: size / 2, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: size * 0.45, fontWeight: 700, border: "1px solid " + t.border.strong, background: t.fill.secondary, color: t.text.primary }}>{name.slice(0, 1).toUpperCase()}</span>;
}
function AccessEditor({ a, set }: { a: { fullAccess: boolean; apps: string[]; shell: boolean }; set: (p: { fullAccess?: boolean; apps?: string[]; shell?: boolean }) => void }) {
const t = useGrokTheme();
const chip = (on: boolean, label: string, onClick: () => void) => <button key={label} type="button" onClick={onClick} style={{ padding: "3px 9px", borderRadius: 999, fontSize: 11, cursor: "pointer", border: "1px solid " + (on ? t.border.strong : t.border.subtle), background: on ? t.fill.secondary : "transparent", color: on ? t.text.primary : t.text.tertiary }}>{on ? "✓ " : ""}{label}</button>;
return (
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", gap: 6 }}>{chip(a.fullAccess, "Full access (default)", () => set({ fullAccess: true }))}{chip(!a.fullAccess, "Restrict", () => set({ fullAccess: false, apps: a.apps.length ? a.apps : MV_APPS.map((x) => x.id) }))}</div>
{a.fullAccess ? <div style={{ fontSize: 11, color: t.text.tertiary }}>All apps, all tools, shell commands allowed.</div> : (
<>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Apps</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{MV_APPS.map((x) => chip(a.apps.includes(x.id), x.id, () => set({ apps: a.apps.includes(x.id) ? a.apps.filter((y) => y !== x.id) : [...a.apps, x.id] })))}</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Tools</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{chip(a.shell, "Shell commands", () => set({ shell: !a.shell }))}{chip(true, "GitHub", () => undefined)}{chip(true, "Notion", () => undefined)}</div>
</>
)}
</div>
);
}
const ORCA_AVATAR_BANDS = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#0ea5e9"];
const ORCA_BOT_HOSTS = ["This computer (Mac mini)", "MacBook (Tailscale)", "Claude Cloud"];
const ORCA_BOT_AGENTS = [
  "Claude Code · Sonnet 4.6 · Default permissions",
  "Claude Code · Opus 4.6 · Full access",
  "Claude Code · Haiku 4.5 · Plan only",
  "Codex · o3 · Default permissions",
];
const ORCA_BOT_TEMPLATES: { id: string; name: string; purpose: string; band: string; skills: string[]; schedules: string[]; connectors: string[] }[] = [
  { id: "Architect", name: "Architect", purpose: AGENT_TEMPLATES.Architect, band: "#6366f1", skills: ["spec-review", "api-contracts"], schedules: [], connectors: ["GitHub", "Notion"] },
  { id: "Security", name: "Security", purpose: AGENT_TEMPLATES.Security, band: "#ec4899", skills: ["dep-audit", "secret-scan"], schedules: ["Nightly audit"], connectors: ["GitHub"] },
  { id: "QA", name: "QA", purpose: AGENT_TEMPLATES.QA, band: "#10b981", skills: ["e2e-triage", "flake-hunter"], schedules: ["Pre-release check"], connectors: ["GitHub", "Notion"] },
  { id: "Docs", name: "Docs", purpose: AGENT_TEMPLATES.Docs, band: "#0ea5e9", skills: ["adr-writer"], schedules: ["Weekly digest"], connectors: ["Notion"] },
];

function NewAgentModal({ onCreate, onClose, projects }: { onCreate: (a: QAgent) => void; onClose: () => void; projects?: string[] }) {
const t = useGrokTheme();
const [name, setName] = useState("");
const [purpose, setPurpose] = useState("");
const [host, setHost] = useState(ORCA_BOT_HOSTS[0]);
const [agentSetup, setAgentSetup] = useState(ORCA_BOT_AGENTS[0]);
const [project, setProject] = useState<string | null>(null);
const [projOpen, setProjOpen] = useState(false);
const [bandIdx, setBandIdx] = useState(0);
const [tplMode, setTplMode] = useState(false);
const [pickedTpl, setPickedTpl] = useState<(typeof ORCA_BOT_TEMPLATES)[number] | null>(null);
const [showQuiboAccess, setShowQuiboAccess] = useState(false);
const [acc, setAcc] = useState({ fullAccess: true, apps: [] as string[], shell: true });
const availProjects = projects && projects.length ? projects : MV_APPS.map((x) => x.id);
const band = pickedTpl ? pickedTpl.band : ORCA_AVATAR_BANDS[bandIdx];
const selStyle: CSSProperties = { width: "100%", padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12.5, boxSizing: "border-box", cursor: "pointer" };
return (
<div data-modal="new-agent" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} style={{ position: "absolute", inset: 0, zIndex: 45, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}>
<div style={{ position: "relative", overflow: "hidden", width: 468, maxWidth: "94%", borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, padding: 20, display: "flex", flexDirection: "column", gap: 14, boxShadow: "0 16px 44px rgba(0,0,0,0.55)" }}>
<div aria-hidden style={{ position: "absolute", left: 0, right: 0, top: 0, height: 78, pointerEvents: "none", background: "linear-gradient(180deg, " + band + "33, transparent)" }} />
<div style={{ position: "relative", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 15.5, fontWeight: 600 }}>{tplMode ? "Choose a template" : "New bot"}</span>
<button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 14, padding: "2px 6px" }}>✕</button>
</div>
{tplMode ? (
<div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ fontSize: 11.5, color: t.text.tertiary }}>Orca bot templates · pre-fills identity, skills, schedules and apps.</div>
{ORCA_BOT_TEMPLATES.map((tpl) => (
<button key={tpl.id} type="button" onClick={() => { setPickedTpl(tpl); setName(tpl.name); setPurpose(tpl.purpose); setTplMode(false); }} style={{ textAlign: "left", padding: "10px 12px", borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, cursor: "pointer", display: "flex", alignItems: "flex-start", gap: 10 }}>
<span style={{ width: 32, height: 32, borderRadius: 16, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 13, background: tpl.band + "26", border: "1px solid " + tpl.band + "88", color: t.text.primary }}>{tpl.name.slice(0, 1)}</span>
<div style={{ flex: 1, minWidth: 0 }}>
<div style={{ fontSize: 13, fontWeight: 600 }}>{tpl.name}</div>
<div style={{ fontSize: 11.5, color: t.text.secondary, marginTop: 2 }}>{tpl.purpose}</div>
<div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 6 }}>
{tpl.skills.length ? <span style={{ fontSize: 10.5, padding: "1px 7px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>{tpl.skills.length} skills</span> : null}
{tpl.schedules.length ? <span style={{ fontSize: 10.5, padding: "1px 7px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>{tpl.schedules.length} schedule</span> : null}
{tpl.connectors.map((c) => <span key={c} style={{ fontSize: 10.5, padding: "1px 7px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>{c}</span>)}
</div>
</div>
</button>
))}
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
<AppButton onClick={() => setTplMode(false)}>← Back</AppButton>
<button type="button" onClick={() => { setPickedTpl(null); setName(""); setPurpose(""); setTplMode(false); }} style={{ background: "transparent", border: "none", color: t.text.tertiary, fontSize: 11.5, cursor: "pointer" }}>Start blank</button>
</div>
</div>
) : (
<>
<div style={{ position: "relative", display: "flex", alignItems: "center", gap: 12 }}>
<button type="button" title="Change picture / color" onClick={() => setBandIdx((i) => (i + 1) % ORCA_AVATAR_BANDS.length)} style={{ width: 48, height: 48, borderRadius: 24, flex: "none", border: "1px solid " + band + "99", background: band + "26", color: t.text.primary, fontSize: 18, fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
{name.trim() ? name.trim().slice(0, 1).toUpperCase() : "🤖"}
</button>
<input aria-label="Name" maxLength={64} value={name} onChange={(e: ChangeEvent<HTMLInputElement>) => setName(e.target.value)} placeholder="Name" style={{ flex: 1, background: "transparent", border: "none", borderBottom: "1px solid " + t.border.subtle, color: t.text.primary, fontSize: 17, fontWeight: 600, padding: "6px 2px", outline: "none" }} />
</div>
<div style={{ borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.base, padding: "8px 11px" }}>
<textarea aria-label="Identity" rows={4} value={purpose} onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setPurpose(e.target.value)} placeholder="Who it is and what it does" style={{ width: "100%", resize: "none", border: "none", background: "transparent", color: t.text.primary, fontSize: 13, lineHeight: 1.45, outline: "none", fontFamily: "inherit", boxSizing: "border-box" }} />
</div>
<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
<label style={{ fontSize: 11.5, color: t.text.secondary, fontWeight: 500 }}>Host</label>
<select aria-label="Host" value={host} onChange={(e: ChangeEvent<HTMLSelectElement>) => setHost(e.target.value)} style={selStyle}>
{ORCA_BOT_HOSTS.map((h) => <option key={h} value={h}>{h}</option>)}
</select>
</div>
<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
<label style={{ fontSize: 11.5, color: t.text.secondary, fontWeight: 500 }}>Agent</label>
<select aria-label="Agent" value={agentSetup} onChange={(e: ChangeEvent<HTMLSelectElement>) => setAgentSetup(e.target.value)} style={selStyle}>
{ORCA_BOT_AGENTS.map((a) => <option key={a} value={a}>{a}</option>)}
</select>
</div>
</div>
<div style={{ position: "relative", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
{project ? (
<span style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 28, padding: "0 6px 0 10px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.fill.secondary, fontSize: 11.5, color: t.text.primary }}>
<span>⎇ {project}</span>
<button type="button" aria-label="Remove project" onClick={() => setProject(null)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 11, padding: "0 3px" }}>✕</button>
</span>
) : (
<button type="button" onClick={() => setProjOpen(!projOpen)} style={{ display: "inline-flex", alignItems: "center", gap: 5, height: 28, padding: "0 11px", borderRadius: 999, border: "1px dashed " + t.border.default, background: "transparent", color: t.text.secondary, fontSize: 11.5, cursor: "pointer" }}>+ Add project</button>
)}
{projOpen && !project ? (
<div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
{availProjects.map((pr) => <button key={pr} type="button" onClick={() => { setProject(pr); setProjOpen(false); }} style={{ padding: "3px 9px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 11, cursor: "pointer" }}>⎇ {pr}</button>)}
</div>
) : null}
</div>
{pickedTpl ? (
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
{pickedTpl.skills.length ? <span style={{ fontSize: 11, padding: "2px 9px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.secondary }}>📖 {pickedTpl.skills.length} skills</span> : null}
{pickedTpl.schedules.length ? <span style={{ fontSize: 11, padding: "2px 9px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.secondary }}>⏱ {pickedTpl.schedules.length} schedule</span> : null}
{pickedTpl.connectors.map((c) => <span key={c} style={{ fontSize: 11, padding: "2px 9px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.secondary }}>🔌 {c}</span>)}
</div>
) : null}
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 8 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 11.5, color: t.text.secondary, display: "inline-flex", alignItems: "center", gap: 6 }}>
Org scope &amp; access: <strong style={{ color: t.text.primary, fontWeight: 500 }}>{acc.fullAccess ? "Full org access" : acc.apps.length + " app(s)"}</strong>
<span style={{ fontSize: 9.5, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>Quibo addition</span>
</span>
<button type="button" onClick={() => setShowQuiboAccess(!showQuiboAccess)} style={{ background: "transparent", border: "none", color: t.text.accent, fontSize: 11, cursor: "pointer" }}>{showQuiboAccess ? "Hide" : "Customize"}</button>
</div>
{showQuiboAccess ? <div style={{ marginTop: 8 }}><AccessEditor a={acc} set={(p) => setAcc({ ...acc, ...p })} /></div> : null}
</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 2 }}>
{pickedTpl ? (
<AppButton onClick={() => setTplMode(true)}>← Back</AppButton>
) : (
<AppButton onClick={() => setTplMode(true)}>⊞ Template</AppButton>
)}
<span style={{ opacity: name.trim() ? 1 : 0.4, pointerEvents: name.trim() ? "auto" : "none" }}>
<AppButton primary onClick={() => onCreate({ id: "ag-" + name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"), name: name.trim(), role: purpose, template: pickedTpl ? pickedTpl.id : "Blank", model: agentSetup.split(" · ").slice(0, 2).join(" · "), ...acc })}>Create</AppButton>
</span>
</div>
</>
)}
</div>
</div>
);
}
type AgentMsg = { me: boolean; text: string; ticketCard?: { id: string; title: string; to: string; delegatedBy?: string; stage: string } };
function AgentChat({ agent, msgs, onSend, onUpdate, onClear, onArchive, onDelete, onOpenTicket, onMakeTicket }: { agent: QAgent; msgs: AgentMsg[]; onSend: (x: string) => void; onUpdate: (p: Partial<QAgent>) => void; onClear: () => void; onArchive: () => void; onDelete: () => void; onOpenTicket?: (id: string) => void; onMakeTicket?: (agentName: string) => void }) {
const t = useGrokTheme();
const [draft, setDraft] = useState("");
const [gear, setGear] = useState(false);
const [confirmDel, setConfirmDel] = useState(false);
const sugg = AGENT_SUGG[agent.template] || AGENT_SUGG.Blank;
const inp = { padding: "6px 9px", borderRadius: 6, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12, width: "100%", boxSizing: "border-box" as const };
return (
<div style={{ display: "flex", gap: 12, flex: 1, minHeight: 480, position: "relative" }}>
<div style={{ flex: 1, minWidth: 0, border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, display: "flex", flexDirection: "column" }}>
<div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderBottom: "1px solid " + t.border.default }}>
<AgentAvatar name={agent.name} size={30} />
<div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{agent.name} {agent.pinned ? <span style={{ fontSize: 10, color: t.text.tertiary }}>· pinned</span> : null}</div><div style={{ fontSize: 11, color: t.text.tertiary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{agent.role || "No role yet"}</div></div>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{agent.model} · memory: auto-compact</span>
{onMakeTicket ? <button type="button" onClick={() => onMakeTicket(agent.name)} style={{ border: "1px solid " + t.border.default, background: "transparent", color: t.text.primary, borderRadius: 6, cursor: "pointer", padding: "3px 8px", fontSize: 11 }}>+ Internal ticket</button> : null}
<button type="button" data-btn="agent-profile" title="Agent profile & settings" onClick={() => setGear(!gear)} style={{ border: "1px solid " + (gear ? t.border.strong : t.border.subtle), background: gear ? t.fill.secondary : "transparent", color: t.text.primary, borderRadius: 6, cursor: "pointer", padding: "2px 8px", fontSize: 13 }}>⚙</button>
</div>
<div style={{ flex: 1, padding: 12, display: "flex", flexDirection: "column", gap: 8, overflowY: "auto" }}>
{msgs.map((m, i) => (
<div key={i} style={{ alignSelf: m.me ? "flex-end" : "flex-start", maxWidth: "78%", padding: "8px 12px", borderRadius: 10, fontSize: 12.5, lineHeight: 1.45, background: m.me ? t.fill.secondary : t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", flexDirection: "column", gap: 8 }}>
<span>{m.text}</span>
{m.ticketCard ? (
<button type="button" data-delegated-card={m.ticketCard.id} onClick={() => onOpenTicket?.(m.ticketCard!.id)} style={{ textAlign: "left", padding: "8px 10px", borderRadius: 8, border: "1px solid " + t.border.strong, background: t.bg.subtle, color: t.text.primary, cursor: "pointer", display: "flex", flexDirection: "column", gap: 4 }}>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
<span style={{ fontSize: 12, fontWeight: 600 }}>{m.ticketCard.id} · {m.ticketCard.title}</span>
<span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.strong, color: t.text.accent }}>Internal</span>
</div>
<div style={{ fontSize: 11, color: t.text.tertiary, display: "flex", gap: 8, flexWrap: "wrap" }}>
<span>Assigned to <strong style={{ color: t.text.primary }}>{m.ticketCard.to}</strong></span>
{m.ticketCard.delegatedBy ? <span>· Delegated by {m.ticketCard.delegatedBy}</span> : null}
<span>· Stage: {m.ticketCard.stage}</span>
<span style={{ color: t.text.accent, marginLeft: "auto" }}>Open ticket →</span>
</div>
</button>
) : null}
</div>
))}
</div>
<div style={{ padding: 10, borderTop: "1px solid " + t.border.default, display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.05em" }}>SUGGESTED BY {agent.name.toUpperCase()}</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{sugg.map((q) => <button key={q} type="button" onClick={() => onSend(q)} style={{ padding: "4px 10px", borderRadius: 999, fontSize: 11.5, border: "1px solid " + t.border.default, background: "transparent", color: t.text.secondary, cursor: "pointer", textAlign: "left" }}>✦ {q}</button>)}</div>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<button type="button" data-chat-mic="1" title="Voice dictation (Orca local/cloud speech-to-text)" onClick={() => { setDraft((prev) => prev ? prev + " Check ET-3601 webhook retries too." : "Audit the webhook retry policy on ET-3601 and flag any missing idempotency keys."); }} style={{ width: 32, height: 32, flex: "none", display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.secondary, cursor: "pointer" }}>
<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" x2="12" y1="19" y2="22" /></svg>
</button>
<input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={"Message " + agent.name + "… (or dictate with mic)"} style={{ flex: 1, padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, fontSize: 12.5 }} />
<AppButton primary onClick={() => { if (draft.trim()) { onSend(draft.trim()); setDraft(""); } }}>Send</AppButton>
</div>
</div>
</div>
{gear ? (
<div data-panel="agent-settings" style={{ width: 292, flex: "none", border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 12, display: "flex", flexDirection: "column", gap: 7, overflowY: "auto" }}>
<div style={{ fontSize: 13, fontWeight: 600 }}>Agent profile · {agent.name}</div>
{agent.responsibilities && agent.responsibilities.length ? (
<div style={{ padding: 8, borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 4 }}>ROLE &amp; RESPONSIBILITIES</div>
{agent.responsibilities.map((r) => <div key={r} style={{ fontSize: 11, color: t.text.secondary, padding: "2px 0" }}>• {r}</div>)}
</div>
) : null}
{agent.delegatesTo && agent.delegatesTo.length ? (
<div style={{ padding: 8, borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 4 }}>DELEGATES TO</div>
{agent.delegatesTo.map((d) => <div key={d.to} style={{ fontSize: 11, color: t.text.secondary, padding: "2px 0" }}><strong style={{ color: t.text.primary }}>→ {d.to}:</strong> {d.when}</div>)}
</div>
) : null}
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>NAME</div><input value={agent.name} onChange={(e) => onUpdate({ name: e.target.value })} style={inp} />
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>ROLE · INSTRUCTIONS</div><textarea value={agent.role} onChange={(e) => onUpdate({ role: e.target.value })} rows={4} style={{ ...inp, resize: "vertical", fontFamily: "inherit" }} />
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>MODEL</div>
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{AGENT_MODELS.map((m) => <button key={m} type="button" onClick={() => onUpdate({ model: m })} style={{ textAlign: "left", padding: "4px 8px", borderRadius: 6, fontSize: 11.5, cursor: "pointer", border: "1px solid " + (agent.model === m ? t.border.strong : t.border.subtle), background: agent.model === m ? t.fill.secondary : "transparent", color: t.text.primary }}>{m}</button>)}</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>ACCESS</div>
<AccessEditor a={agent} set={(p) => onUpdate(p)} />
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>MEMORY</div>
<div style={{ fontSize: 11, color: t.text.secondary }}>Older messages auto-compact into a summary. Notes file: 12 notes · <span style={{ color: t.text.accent }}>View / edit memory</span></div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}><AppButton onClick={onClear}>Clear context</AppButton><AppButton onClick={onArchive}>{agent.archived ? "Unarchive" : "Archive"}</AppButton></div>
<button type="button" onClick={() => setConfirmDel(true)} style={{ marginTop: 4, padding: "6px 10px", borderRadius: 6, border: "1px solid " + t.text.danger, background: "transparent", color: t.text.danger, fontSize: 12, cursor: "pointer" }}>Delete agent</button>
</div>
) : null}
{confirmDel ? (
<div data-modal="confirm-delete" style={{ position: "absolute", inset: 0, zIndex: 40, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center" }}>
<div style={{ width: 360, borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
<div style={{ fontSize: 15, fontWeight: 600 }}>Delete {agent.name}?</div>
<div style={{ fontSize: 12, color: t.text.secondary }}>Its chat, memory notes and settings are removed. Ticket agents are not affected. This can't be undone.</div>
<div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}><AppButton onClick={() => setConfirmDel(false)}>Cancel</AppButton><button type="button" onClick={() => { setConfirmDel(false); onDelete(); }} style={{ padding: "5px 12px", borderRadius: 6, border: "none", background: t.text.danger, color: t.bg.base, fontSize: 12, fontWeight: 600, cursor: "pointer" }}>Delete</button></div>
</div>
</div>
) : null}
</div>
);
}
function Mv2AgentsBlock({ agents, onChat, onPipeline }: { agents: QAgent[]; onChat: (id: string) => void; onPipeline: (id: string) => void }) {
const t = useGrokTheme();
const [open, setOpen] = useState<Record<string, boolean>>({ "ET-3601": true });
const [sup, setSup] = useState<string | null>(null);
const st = (x: MvAgent["state"]) => x === "done" ? t.text.success : x === "running" ? t.text.accent : x === "waiting" ? t.text.warning : t.text.tertiary;
return (
<div data-block="mv2-agents" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em" }}>YOUR AGENTS · chat</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{agents.filter((a) => !a.archived).map((a) => <button key={a.id} type="button" onClick={() => onChat(a.id)} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 10px", borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle, color: t.text.primary, fontSize: 12, cursor: "pointer" }}><AgentAvatar name={a.name} size={18} />{a.name}</button>)}</div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginTop: 4 }}>BY TICKET · ticket agents, supervise only</div>
{MV_TICKETS.map((x) => (
<div key={x.id} style={{ border: "1px solid " + t.border.subtle, borderRadius: 8, padding: 8, display: "flex", flexDirection: "column", gap: 5, background: t.bg.subtle }}>
<button type="button" onClick={() => setOpen((p) => ({ ...p, [x.id]: !p[x.id] }))} style={{ display: "flex", justifyContent: "space-between", background: "transparent", border: "none", color: t.text.primary, fontSize: 12.5, cursor: "pointer", textAlign: "left", padding: 0 }}><span>{open[x.id] ? "▾" : "▸"} <b>{x.id}</b> · {x.title}</span><span style={{ fontSize: 11, color: t.text.tertiary }}>{MV_FLOW[x.phase]} · {x.agents.length} agents · {x.apps.join(" + ")}</span></button>
{open[x.id] ? x.agents.map((a, i) => (
<div key={i} style={{ display: "grid", gridTemplateColumns: "170px 1fr auto", gap: 8, alignItems: "center", fontSize: 11.5, padding: "4px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<span><span style={{ color: st(a.state) }}>●</span> {a.role}{a.app ? <span style={{ color: t.text.tertiary }}> · {a.app}</span> : null}</span>
<span style={{ color: t.text.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.line}</span>
{a.state === "running" || a.state === "waiting" ? <button type="button" onClick={() => (FACTORY_PIPELINE.some((p) => p.id === x.id && p.statusGroup === "Running") ? onPipeline(x.id) : setSup(sup === x.id + ":" + i ? null : x.id + ":" + i))} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 5, border: "1px solid " + t.border.default, background: sup === x.id + ":" + i ? t.fill.secondary : "transparent", color: t.text.primary, cursor: "pointer" }}>Supervise</button> : <span style={{ fontSize: 10, color: t.text.tertiary }}>{a.state}</span>}
</div>
)) : null}
{sup && sup.startsWith(x.id + ":") ? <div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, padding: 8, borderRadius: 6, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.secondary, whiteSpace: "pre-wrap" }}>{"[read-only mirror] " + x.agents[Number(sup.split(":")[1])].role + " · " + (x.agents[Number(sup.split(":")[1])].app || x.id) + "\n$ " + x.agents[Number(sup.split(":")[1])].line + "\n✓ following " + (x.agents[Number(sup.split(":")[1])].app || "org") + " branch rules"}</div> : null}
</div>
))}
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginTop: 4 }}>TERMINAL TREE</div>
</div>
);
}
function Mv2AutosBlock() {
const t = useGrokTheme();
const [autos, setAutos] = useState([
{ id: "gk", name: "Gatekeeper", trig: "Event · when pipeline is green", act: "Decide: needs human (Gate in Needs you) or merge", scope: "Org default", on: true },
{ id: "nd", name: "Nightly digest", trig: "Scheduled · every day 07:00", act: "Post summary to Slack #lh-dev", scope: "Org default", on: true },
{ id: "sb", name: "Stale branch cleanup", trig: "Scheduled · Sundays 03:00", act: "Delete merged worktrees on this Mac", scope: "Local (this Mac)", on: false },
]);
return (
<div data-block="mv2-autos" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ fontSize: 11.5, color: t.text.tertiary }}>Scheduled or event-triggered. Org default runs for the whole org; Local runs only on this Mac.</div>
{autos.map((a) => (<div key={a.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: 10, borderRadius: 8, border: "1px solid " + t.border.subtle, background: t.bg.subtle }}>
<div><div style={{ fontSize: 13, fontWeight: 600 }}>{a.name}</div><div style={{ fontSize: 11.5, color: t.text.secondary }}>{a.trig} → {a.act}</div></div>
<div style={{ display: "flex", gap: 6 }}>
<button type="button" onClick={() => setAutos(autos.map((x) => x.id === a.id ? { ...x, scope: x.scope === "Org default" ? "Local (this Mac)" : "Org default" } : x))} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.border.default, background: "transparent", color: t.text.primary, cursor: "pointer" }}>{a.scope}</button>
<button type="button" onClick={() => setAutos(autos.map((x) => x.id === a.id ? { ...x, on: !x.on } : x))} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 5, border: "1px solid " + t.border.default, background: a.on ? t.fill.successSubtle : "transparent", color: a.on ? t.text.success : t.text.tertiary, cursor: "pointer" }}>{a.on ? "On" : "Off"}</button>
</div></div>))}
</div>
);
}
function Mv2AppBlock({ id, onTicket, secretsMode = "a", orgSecrets = INITIAL_ORG_SECRETS, appSecrets = INITIAL_APP_SECRETS, onAddAppSecret, defaultTab = "prs" }: { id: string; onTicket: (tid: string) => void; secretsMode?: "a" | "b" | "c"; orgSecrets?: SecretEntry[]; appSecrets?: Record<SecretEnv, SecretEntry[]>; onAddAppSecret?: (env: SecretEnv, entry: SecretEntry) => void; defaultTab?: "prs" | "settings"; }) {
const t = useGrokTheme();
const [tab, setTab] = useState<"prs" | "settings">(defaultTab);
const [secEnv, setSecEnv] = useState<SecretEnv>("Staging");
const [revMap, setRevMap] = useState<Record<string, boolean>>({});
const [newKey, setNewKey] = useState<string>("");
const [newVal, setNewVal] = useState<string>("");
const [addingSec, setAddingSec] = useState<boolean>(false);
const [prFilter, setPrFilter] = useState<"all" | "open" | "review" | "merged">("all");
const [openPrNum, setOpenPrNum] = useState<number | null>(null);
const app = MV_APPS.find((x) => x.id === id);
const repoPrs = APP_PRS.filter((p) => p.repo === id);
const shownPrs = repoPrs.filter((p) => prFilter === "all" ? true : prFilter === "open" ? p.state === "open" : prFilter === "review" ? p.review === "requested" && p.state === "open" : p.state === "merged");
const openCount = repoPrs.filter((p) => p.state === "open").length;
return (
<div data-block="mv2-app" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", borderBottom: "1px solid " + t.border.default, paddingBottom: 8 }}>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<button type="button" onClick={() => setTab("prs")} style={{ padding: "5px 11px", borderRadius: 7, fontSize: 12, fontWeight: tab === "prs" ? 600 : 400, cursor: "pointer", border: "1px solid " + (tab === "prs" ? t.border.strong : t.border.subtle), background: tab === "prs" ? t.fill.secondary : "transparent", color: t.text.primary }}>Pull requests ({openCount} open)</button>
<button type="button" onClick={() => setTab("settings")} style={{ padding: "5px 11px", borderRadius: 7, fontSize: 12, fontWeight: tab === "settings" ? 600 : 400, cursor: "pointer", border: "1px solid " + (tab === "settings" ? t.border.strong : t.border.subtle), background: tab === "settings" ? t.fill.secondary : "transparent", color: t.text.secondary }}>App settings</button>
</div>
<span style={{ fontSize: 11, color: t.text.tertiary }}>Repo: github.com/Learning-Heroes/{id} · Orca PR view</span>
</div>
{tab === "prs" ? (
<DeckCard title={"Pull requests · " + id}>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10, alignItems: "center" }}>
{([["all", "All (" + repoPrs.length + ")"], ["open", "Open"], ["review", "Review requested"], ["merged", "Merged"]] as const).map(([k, lbl]) => (
<button key={k} type="button" onClick={() => setPrFilter(k)} style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, cursor: "pointer", border: "1px solid " + (prFilter === k ? t.border.strong : t.border.subtle), background: prFilter === k ? t.fill.secondary : "transparent", color: prFilter === k ? t.text.primary : t.text.secondary }}>{lbl}</button>
))}
</div>
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
{shownPrs.map((pr) => {
const expanded = openPrNum === pr.num;
return (
<div key={pr.num} data-pr={pr.num} style={{ borderRadius: 8, border: "1px solid " + (expanded ? t.border.strong : t.border.subtle), background: t.bg.base, padding: "9px 11px" }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
<button type="button" onClick={() => setOpenPrNum(expanded ? null : pr.num)} style={{ flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: "none", padding: 0, cursor: "pointer", color: t.text.primary }}>
<div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
<span style={{ fontSize: 12, color: pr.state === "merged" ? t.text.accent : t.text.success }}>⎇</span>
<span style={{ fontSize: 12.5, fontWeight: 600 }}>#{pr.num} {pr.title}</span>
<span style={{ fontSize: 10.5, fontFamily: "ui-monospace, monospace", color: t.text.tertiary }}>{pr.branch}</span>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, fontSize: 11, color: t.text.tertiary, flexWrap: "wrap" }}>
<span>by <strong style={{ color: t.text.secondary }}>{pr.author}</strong></span>
<span>· {pr.updated}</span>
<span style={{ fontFamily: "ui-monospace, monospace", color: t.text.success }}>+{pr.add}</span>
<span style={{ fontFamily: "ui-monospace, monospace", color: t.text.danger }}>−{pr.del}</span>
</div>
</button>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
<button type="button" onClick={() => onTicket(pr.ticketId)} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.border.default, background: t.bg.subtle, color: t.text.accent, cursor: "pointer" }}>{pr.ticketId}</button>
<StatusPill tone={pr.ci === "pass" ? "success" : pr.ci === "running" ? "warning" : "danger"}>{pr.ci === "pass" ? "✓ CI passed" : pr.ci === "running" ? "● Checks running" : "✕ 1 check failed"}</StatusPill>
<StatusPill tone={pr.review === "approved" ? "success" : pr.review === "requested" ? "accent" : "warning"}>{pr.review === "approved" ? "Approved" : pr.review === "requested" ? "Review requested" : "Changes requested"}</StatusPill>
</div>
</div>
{expanded ? (
<div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
<div style={{ fontSize: 11, color: t.text.secondary }}>Changed files: {pr.files.join(" · ")}</div>
<div style={{ display: "flex", gap: 6 }}>
<AppButton onClick={() => onTicket(pr.ticketId)}>Open ticket {pr.ticketId} →</AppButton>
<AppButton primary onClick={() => setOpenPrNum(null)}>Review diff (Orca)</AppButton>
</div>
</div>
) : null}
</div>
);
})}
{shownPrs.length === 0 ? <div style={{ fontSize: 12, color: t.text.tertiary, padding: 8 }}>No pull requests match this filter.</div> : null}
</div>
</DeckCard>
) : (
<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(240px, 1fr))", gap: 12 }}>
<DeckCard title="Branch rules">{(app ? app.rules : ["main · protected · 1 review required", "feat/* · squash or merge via Quibo gate"]).map((r) => <div key={r} style={{ fontSize: 11.5, padding: "4px 0", fontFamily: "ui-monospace, monospace", borderBottom: "1px solid " + t.border.subtle }}>{r}</div>)}</DeckCard>
<DeckCard title="Workflow & specs"><div style={{ fontSize: 12, marginBottom: 8 }}>{app ? app.specs : "Linked to org workflow (Spec → Dev → Test → Review → Gate → Merge → Deploy)."}</div><div style={{ fontSize: 11, color: t.text.tertiary }}>Managed in Organization → Workflows.</div></DeckCard>
</div>
{secretsMode !== "c" ? (() => {
const envRows = appSecrets[secEnv] || [];
const orgKeys = new Set(orgSecrets.map((s) => s.key));
const appKeys = new Set(envRows.map((s) => s.key));
const inherited = secretsMode === "a" ? orgSecrets.filter((s) => !appKeys.has(s.key)) : [];
return (
<div data-app-secrets="1">
<DeckCard
  title={"Secrets & environments · " + id}
  badge={<span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>Built on Orca Project Secrets</span>}
  actionLabel={addingSec ? "Cancel" : "+ Add secret"}
  onAction={() => setAddingSec(!addingSec)}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
<div style={{ display: "inline-flex", gap: 4 }}>
{(["Development", "Staging", "Production"] as SecretEnv[]).map((env) => (
<button key={env} type="button" onClick={() => setSecEnv(env)} style={{ padding: "3px 9px", borderRadius: 6, fontSize: 11, cursor: "pointer", border: "1px solid " + (secEnv === env ? t.border.strong : t.border.subtle), background: secEnv === env ? t.fill.secondary : "transparent", color: secEnv === env ? t.text.primary : t.text.secondary }}>{env}</button>
))}
</div>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Masked in Quibo DB / Keychain · never in git · injected at agent run</span>
</div>
{addingSec ? (
<div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
<input value={newKey} onChange={(e: ChangeEvent<HTMLInputElement>) => setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} placeholder="SECRET_NAME" style={{ width: 170, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, fontSize: 11.5, fontFamily: "ui-monospace, monospace" }} />
<input value={newVal} onChange={(e: ChangeEvent<HTMLInputElement>) => setNewVal(e.target.value)} placeholder="Value (sealed locally)" style={{ flex: 1, minWidth: 160, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, fontSize: 11.5 }} />
<AppButton primary onClick={() => { if (newKey.trim() && newVal.trim() && onAddAppSecret) { onAddAppSecret(secEnv, { key: newKey.trim(), value: newVal.trim(), provider: "Keychain" }); setNewKey(""); setNewVal(""); setAddingSec(false); } }}>Save</AppButton>
</div>
) : null}
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
{envRows.map((s) => {
const overrides = secretsMode === "a" && orgKeys.has(s.key);
const rk = secEnv + ":" + s.key;
const shown = Boolean(revMap[rk]);
return (
<div key={s.key} style={{ display: "grid", gridTemplateColumns: "minmax(150px, 1.2fr) 1fr auto auto", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, fontSize: 11.5 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>
<span>{s.key}</span>
{overrides ? <span data-overrides-org="1" style={{ fontSize: 9.5, fontFamily: "inherit", fontWeight: 500, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.text.warning, color: t.text.warning }}>overrides org</span> : null}
</span>
<span style={{ fontFamily: "ui-monospace, monospace", color: t.text.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shown ? s.value : "••••••••••••"}</span>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{s.provider}</span>
<button type="button" onClick={() => setRevMap((p) => ({ ...p, [rk]: !shown }))} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 5, padding: "2px 6px", fontSize: 10, color: t.text.secondary, cursor: "pointer" }}>{shown ? "Hide" : "Reveal"}</button>
</div>
);
})}
</div>
{inherited.length > 0 ? (
<div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid " + t.border.subtle }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 5 }}>INHERITED FROM ORG SECRETS ({inherited.length})</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
{inherited.map((s) => (
<span key={s.key} style={{ fontSize: 10.5, fontFamily: "ui-monospace, monospace", padding: "2px 7px", borderRadius: 5, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>{s.key} · {s.provider}</span>
))}
</div>
</div>
) : null}
</DeckCard>
</div>
);
})() : (
<DeckCard title="Secrets">
<div style={{ fontSize: 11.5, color: t.text.tertiary }}>D12 Option C active: secrets are managed centrally in Organization → Secrets.</div>
</DeckCard>
)}
</div>
)}
</div>
);
}
const ORG_NAV_V3: { group: string; items: [SettingsTab, string][] }[] = [
{ group: "ORGANIZATION", items: [["org", "Overview"], ["rbac", "Members & roles"], ["workflows", "Workflows"], ["secrets", "Secrets"], ["integrations", "Integrations"], ["machines", "Remote hosts"], ["budgets", "Budgets"]] },
];
const ORCA_SETTINGS_NAV: { group: string; items: [SettingsTab, string][] }[] = [
{ group: "AGENTS", items: [["agents-cfg", "Agents"], ["profiles", "AI Provider Accounts"], ["bots-cfg", "Bots"], ["chat-voice", "Chat & voice"], ["orchestration", "Orchestration"], ["automations-cfg", "Automations"], ["browser-use", "Browser & computer use"], ["skills-mcp", "Skills & MCP"]] },
{ group: "CONNECTIONS", items: [["machines", "Remote hosts"], ["mobile", "Mobile"], ["integrations-orca", "Integrations"], ["sharing", "Sharing"]] },
{ group: "WORKSPACE", items: [["workspaces-input", "Workspaces & input"], ["terminal", "Terminal"], ["git-review", "Git & review"]] },
{ group: "APP", items: [["account", "Profile"], ["appearance", "Appearance"], ["notifications", "Notifications"], ["shortcuts", "Keyboard shortcuts"], ["privacy", "Privacy & security"]] },
];
function ProposalsPanel({ onPreview }: { onPreview?: (action: string) => void }) {
const t = useGrokTheme();
const [pick, setPick] = useState<Record<string, string>>({});
return (
<div data-proposals="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
<div style={{ fontSize: 12, color: t.text.secondary }}>Open decisions. Click Preview to jump straight into that screen in the prototype above, or pick an option to mark your preference.</div>
{PROPOSALS.map((p) => (
<div key={p.id} data-proposal={p.id} style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 12 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: p.desc ? 4 : 8 }}>
<span style={{ fontSize: 14, fontWeight: 600 }}>{p.id} · {p.q}</span>
{pick[p.id] ? <StatusPill tone="success">Picked: {pick[p.id]}</StatusPill> : null}
</div>
{p.desc ? <div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 8 }}>{p.desc}</div> : null}
<div style={{ display: "grid", gridTemplateColumns: "repeat(" + p.opts.length + ", minmax(0, 1fr))", gap: 10 }}>
{p.opts.map((o) => (
<div key={o.k} style={{ border: "1px solid " + (pick[p.id] === o.k ? t.text.success : t.border.subtle), borderRadius: 8, padding: 9, background: t.bg.base, display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ fontWeight: 700, fontSize: 13 }}>{o.k}</span><span style={{ fontSize: 11.5, flex: 1, fontWeight: 500 }}>{o.title}</span>{p.rec === o.k ? <StatusPill tone="accent">Recommended</StatusPill> : null}</div>
<MiniMock m={o.mock} />
<div style={{ fontSize: 11, color: t.text.success }}>+ {o.pro}</div>
<div style={{ fontSize: 11, color: t.text.danger }}>− {o.con}</div>
<div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: "auto", paddingTop: 2 }}>
<button type="button" onClick={() => setPick((q) => ({ ...q, [p.id]: o.k }))} style={{ padding: "3px 10px", borderRadius: 6, fontSize: 11, cursor: "pointer", border: "1px solid " + t.border.default, background: pick[p.id] === o.k ? t.fill.secondary : "transparent", color: t.text.primary }}>{pick[p.id] === o.k ? "✓ Picked" : "Pick " + o.k}</button>
{o.preview && onPreview ? <button type="button" onClick={() => onPreview(o.preview!)} style={{ padding: "3px 10px", borderRadius: 6, fontSize: 11, cursor: "pointer", border: "1px solid " + t.border.subtle, background: "transparent", color: t.text.accent }}>{o.previewLabel || "Preview →"}</button> : null}
</div>
</div>
))}
</div>
</div>
))}
</div>
);
}
function PhaseDots({ phases, details }: { phases: PipelineRow["phases"]; details?: PhaseDetail[] }) {
const t = useGrokTheme();
const colorOf = (s: PhaseState) =>
s === "done" ? t.text.success : s === "active" ? t.text.accent : s === "stuck" ? t.text.danger : t.border.strong;
return (
<div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
{phases.map((p, i) => {
const d = details?.[i];
const tip = d ? d.label + ": " + p + " (" + d.at + " · " + d.actor + ")" : PHASE_LABELS[i] + ": " + p;
return (
<span key={PHASE_LABELS[i]} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
<span
title={tip}
style={{
width: 8,
height: 8,
borderRadius: 4,
background: p === "pending" ? "transparent" : colorOf(p),
border: "1.5px solid " + colorOf(p),
display: "inline-block",
}}
/>
{i < phases.length - 1 ? (
<span style={{ width: 6, height: 1, background: p === "done" ? t.text.success : t.border.default, display: "inline-block" }} />
) : null}
</span>
);
})}
</div>
);
}

function SoonBadge({ label = "Próximamente" }: { label?: string }) {
const t = useGrokTheme();
return (
<span
style={{
display: "inline-flex",
alignItems: "center",
fontSize: 10,
lineHeight: "15px",
padding: "1px 6px",
borderRadius: 999,
background: t.fill.warningSubtle,
color: t.text.warning,
border: "1px solid " + t.text.warning,
whiteSpace: "nowrap",
fontWeight: 500,
}}
>
{label}
</span>
);
}

function StatusPill({
children,
tone = "neutral",
}: {
children: ReactNode;
tone?: "neutral" | "success" | "warning" | "danger" | "accent";
}) {
const t = useGrokTheme();
const styles: Record<string, { bg: string; fg: string; bd: string }> = {
neutral: { bg: t.fill.secondary, fg: t.text.secondary, bd: t.border.default },
success: { bg: t.fill.successSubtle, fg: t.text.success, bd: t.border.weak },
warning: { bg: t.fill.warningSubtle, fg: t.text.warning, bd: t.border.weak },
danger: { bg: t.fill.dangerSubtle, fg: t.text.danger, bd: t.border.weak },
accent: { bg: t.fill.accentSubtle, fg: t.text.accent, bd: t.border.weak },
};
const s = styles[tone];
return (
<span
style={{
display: "inline-flex",
alignItems: "center",
gap: 4,
fontSize: 10.5,
lineHeight: "16px",
padding: "1px 7px",
borderRadius: 999,
background: s.bg,
color: s.fg,
border: "1px solid " + s.bd,
whiteSpace: "nowrap",
}}
>
{children}
</span>
);
}

function AppButton({
children,
primary,
onClick,
}: {
children: ReactNode;
primary?: boolean;
onClick?: () => void;
}) {
const t = useGrokTheme();
return (
<button
type="button"
onClick={onClick}
style={{
fontSize: 11.5,
lineHeight: "16px",
padding: "4px 10px",
borderRadius: 6,
cursor: "pointer",
background: primary ? t.fill.primary : t.bg.subtle,
color: primary ? t.text.onPrimary : t.text.primary,
border: "1px solid " + (primary ? t.fill.primary : t.border.default),
whiteSpace: "nowrap",
fontWeight: primary ? 600 : 400,
}}
>
{children}
</button>
);
}

function DeckCard({
title,
badge,
actionLabel,
onAction,
children,
style,
}: {
title: string;
badge?: ReactNode;
actionLabel?: string;
onAction?: () => void;
children: ReactNode;
style?: CSSProperties;
}) {
const t = useGrokTheme();
return (
<div
style={{
background: t.bg.subtle,
border: "1px solid " + t.border.subtle,
borderRadius: 8,
padding: 12,
display: "flex",
flexDirection: "column",
gap: 10,
minWidth: 0,
...style,
}}
>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
<div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
<span style={{ fontSize: 12.5, fontWeight: 600, color: t.text.primary }}>{title}</span>
{badge}
</div>
{actionLabel ? (
<button
type="button"
onClick={onAction}
style={{
background: "transparent",
border: "none",
padding: 0,
cursor: "pointer",
fontSize: 11.5,
color: t.text.secondary,
whiteSpace: "nowrap",
}}
>
{actionLabel}
</button>
) : null}
</div>
{children}
</div>
);
}

type ScreenState = "normal" | "empty" | "loading" | "error";
const OB_REPOS = ["herolabs-frontend", "herolabs-backend", "learning-heroes-ai", "lh-universe", "lh-admin", "lh-landing", "quibo", "quibo-ops", "orca-fork-notes"];
const SLACK_NOTE = "Chat and notifications. Not a ticket source; tickets come from Notion, Jira or GitHub.";
const OB_STEPS = ["Welcome", "Claude account", "Organization", "Connectors", "Projects", "Done"];
const SETTINGS_NAV: { group: string; items: [SettingsTab, string][] }[] = [
...ORG_NAV_V3,
...ORCA_SETTINGS_NAV,
];
const CONNECTORS: { id: string; name: string; hint: string; initial: string; soon?: boolean }[] = [
{ id: "github", name: "GitHub", hint: "Repos, PRs, CI checks · GitHub Issues as ticket source", initial: "connected" },
{ id: "notion", name: "Notion", hint: "Ticket board and specs", initial: "error" },
{ id: "jira", name: "Jira", hint: "Ticket source", initial: "off" },
{ id: "slack", name: "Slack", hint: "Chat with the lead agent (@quibo) and get notifications. " + SLACK_NOTE, initial: "off", soon: true },
];
const ORG_LINKS: Record<OrgId, [string, string][]> = {
lh: [["Notion sprint board", "https://www.notion.so/sample-lh-sprint-board"], ["GitHub org", "https://github.com/Learning-Heroes"], ["Staging", "https://staging.learningheroes.com"]],
qb: [["GitHub issues", "https://github.com/omarjesusperezortiz/quibo/issues"], ["quibo-ops backlog", "https://github.com/omarjesusperezortiz/quibo-ops"]],
};
const BOTS: Record<OrgId, { id: string; short: string; name: string; where: string; does: string; soon?: boolean }[]> = {
lh: [
{ id: "b-gh", short: "GitHub App", name: "quibo-bot · GitHub App", where: "Comments on PRs in learning-heroes-ai and lh-universe", does: "Posts review-agent diagrams and CI summaries" },
{ id: "b-notion", short: "Notion sync", name: "Notion sync bot", where: "LH sprint board", does: "Moves cards as tickets change phase" },
{ id: "b-slack", short: "Slack @quibo", name: "@quibo · Slack", where: "#lh-dev · DMs", does: "Chat with the lead agent (@quibo) and get Needs you notifications. " + SLACK_NOTE, soon: true },
],
qb: [
{ id: "b-gh-qb", short: "GitHub App", name: "quibo-bot · GitHub App", where: "Issues and PRs in quibo", does: "Posts review-agent diagrams and CI summaries" },
{ id: "b-tg", short: "Telegram", name: "Quibo · Telegram", where: "Private chat with Omar", does: "Pings when a ticket gets stuck", soon: true },
],
};
const EMPTY_COPY: Partial<Record<ViewId, [string, string, string]>> = {
home: ["No activity yet", "Connect a project and drop your first ticket.", "Connect a project"],
needs: ["You're all caught up", "No specs or merges waiting for you.", "Back to Home"],
tasks: ["No tasks synced", "Connect Notion or GitHub issues to pull tickets.", "Open connectors"],
agents: ["No agents running", "Agents start when a ticket is approved.", "Open Pipeline"],
factory: ["Pipeline is empty", "Tickets appear here once a spec is approved.", "Create a ticket"],
automations: ["No automations", "Schedule a nightly triage or a weekly digest.", "New automation"],
project: ["No activity in this project", "Nothing is running here yet.", "Back"],
bots: ["No bots connected", "Connect GitHub or Slack to add a bot.", "Open connectors"],
};

export default function App() {
const t = useGrokTheme();
const [orgId, setOrgId] = useState<OrgId>("lh");
const [view, setView] = useState<ViewId>("home");
const [machineScope, setMachineScope] = useState<MachineScope>("mini");
const [settingsTab, setSettingsTab] = useState<SettingsTab>("org");
const [gates, setGates] = useState<GateItem[]>(INITIAL_GATES);
const [gatesFilter, setGatesFilter] = useState<"pending" | "all">("pending");
const [focusedGateId, setFocusedGateId] = useState<string | null>(null);
const [autos, setAutos] = useState<AutoItem[]>(INITIAL_AUTOS);
const [selectedAutoId, setSelectedAutoId] = useState<string>("a-1");
const [taskFilter, setTaskFilter] = useState<string>("All");
const [taskSearch, setTaskSearch] = useState<string>("");
const [taskMode, setTaskMode] = useState<"list" | "board">("list");
const [selectedTaskId, setSelectedTaskId] = useState<string>("ET-3601");
const [selectedSessionId, setSelectedSessionId] = useState<string>("s-main-lh");
const [agentRuntimeFilter, setAgentRuntimeFilter] = useState<"all" | "local" | "cloud">("all");
const [teleportNotice, setTeleportNotice] = useState<string>("");
const [factoryTab, setFactoryTab] = useState<FactoryTab>("pipeline");
const [pipeFilter, setPipeFilter] = useState<string>("All");
const [pipeSearch, setPipeSearch] = useState<string>("");
const [selectedPipelineId, setSelectedPipelineId] = useState<string | null>(null);
const [ciExpanded, setCiExpanded] = useState<boolean>(true);
const [drawerTab, setDrawerTab] = useState<DrawerTab>("overview");
const [previewOn, setPreviewOn] = useState<Record<string, boolean>>({ "ET-3549": true });
const [pins, setPins] = useState<{ ticket: string; x: number; y: number; text: string; sent: boolean }[]>([]);
const [pinDraft, setPinDraft] = useState<string>("");
const [superviseId, setSuperviseId] = useState<string | null>(null);
const [mirror, setMirror] = useState<string[]>([]);
const [supPaused, setSupPaused] = useState<boolean>(false);
const [supStopped, setSupStopped] = useState<boolean>(false);
const [takeOver, setTakeOver] = useState<boolean>(false);
const [agentMsg, setAgentMsg] = useState<string>("");
const [elapsed, setElapsed] = useState<number>(0);
const [pulse, setPulse] = useState<boolean>(true);
const streamTick = useRef<number>(0);
const [costRange, setCostRange] = useState<TimeRange>("30d");
const [evalRange, setEvalRange] = useState<TimeRange>("30d");
const [hoveredCostWeek, setHoveredCostWeek] = useState<CostWeek | null>(null);
const [hoveredEvalWeek, setHoveredEvalWeek] = useState<EvalTrendPoint | null>(null);
const [cmdOpen, setCmdOpen] = useState<boolean>(false);
const [cmdQuery, setCmdQuery] = useState<string>("");
const [toast, setToast] = useState<string>("");
const [backEntry, setBackEntry] = useState<NavEntry | null>(null);
const [showProps, setShowProps] = useState<boolean>(false);
const mv2 = showProps;
const [propModel, setPropModel] = useState<"v2" | "v3">("v2");
const mv3 = showProps && propModel === "v3";
const [moreOpen, setMoreOpen] = useState<boolean>(false);
const [orgMenu, setOrgMenu] = useState<boolean>(false);
const [meMenu, setMeMenu] = useState<boolean>(false);
const [prefsOpen, setPrefsOpen] = useState<boolean>(false);
const [prefsTab, setPrefsTab] = useState<string>("Appearance");
const [settingsScope, setSettingsScope] = useState<"org" | "you">("org");
const [settingsModalOpen, setSettingsModalOpen] = useState<boolean>(false);
const [orgSignInOpen, setOrgSignInOpen] = useState<boolean>(false);
const [orgSignInEmail, setOrgSignInEmail] = useState<string>("");
const [orgSignInStep, setOrgSignInStep] = useState<"email" | "sent">("email");
const [accountBOpen, setAccountBOpen] = useState<boolean>(false);
const [linkedEmails, setLinkedEmails] = useState<Record<OrgId, string>>({ lh: "you@learningheroes.com", qb: "omarjesus.perezortiz@gmail.com" });
const [connHL, setConnHL] = useState<string>("");
const openOrgSettings = (tab: SettingsTab) => { setSettingsScope("org"); setSettingsTab(tab); setOrgMenu(false); setMeMenu(false); if (showProps && propModel === "v3") { setSettingsModalOpen(true); } else { setView("settings"); } };
const openYourSettings = (tab: SettingsTab) => { setSettingsScope("you"); setSettingsTab(tab); setOrgMenu(false); setMeMenu(false); if (showProps && propModel === "v3") { setSettingsModalOpen(true); } else { setView("settings"); } };
useEffect(() => {
const onEsc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { setSettingsModalOpen(false); setNewAgentOpen(false); setOrgSignInOpen(false); setAccountBOpen(false); setOrgMenu(false); setMeMenu(false); } };
window.addEventListener("keydown", onEsc);
return () => window.removeEventListener("keydown", onEsc);
}, []);
const [qAgents, setQAgents] = useState<QAgent[]>(INITIAL_QAGENTS);
const [agentId, setAgentId] = useState<string>("lead");
const [agentChats, setAgentChats] = useState<Record<string, AgentMsg[]>>({
  security: [
    { me: true, text: "Can you redesign the multi-tenant webhook architecture between herolabs-frontend and herolabs-backend?" },
    { me: false, text: "That's Architect's area — delegated as internal ticket QB-I-12 to Architect. I'll review the HMAC & replay boundary once the ADR is ready.", ticketCard: { id: "QB-I-12", title: "Redesign multi-tenant webhook architecture (FE ↔ BE)", to: "Architect", delegatedBy: "Security", stage: "Spec" } },
  ],
});
const [unifiedTickets, setUnifiedTickets] = useState<UnifiedTicket[]>(INITIAL_UNIFIED_TICKETS);
const [uViewMode, setUViewMode] = useState<"board" | "list">("list");
const [uSrcFilter, setUSrcFilter] = useState<"all" | "notion" | "internal">("all");
const [uSelectedId, setUSelectedId] = useState<string>("QB-I-12");
const [newTicketOpen, setNewTicketOpen] = useState<boolean>(false);
const [ntTitle, setNtTitle] = useState<string>("");
const [ntSource, setNtSource] = useState<"internal" | "notion">("internal");
const [ntAssign, setNtAssign] = useState<string>("Architect");
const [ntApp, setNtApp] = useState<string>("herolabs-backend");
const [pipelineLabel, setPipelineLabel] = useState<"Pipeline" | "Workflows" | "Runs">("Pipeline");
const [agentsLayout, setAgentsLayout] = useState<"a" | "b" | "c">("a");
const [expandedTicketRows, setExpandedTicketRows] = useState<Record<string, boolean>>({ "ET-3601": true, "QB-I-12": true });
const [selectedCleanAgent, setSelectedCleanAgent] = useState<string>("s-main-lh");
const [agentsFilterC, setAgentsFilterC] = useState<"all" | "standing" | "ticket">("all");
const [showInternalInTasks, setShowInternalInTasks] = useState<boolean>(true);
const [obGhOrg, setObGhOrg] = useState<string>("All");
const [machinesMode, setMachinesMode] = useState<"a" | "b" | "c">("a");
const [resMode, setResMode] = useState<"a" | "b" | "c">("a");
const [resPopOpen, setResPopOpen] = useState<boolean>(false);
const [statusBarResOn, setStatusBarResOn] = useState<boolean>(true);
const [headerMachPop, setHeaderMachPop] = useState<boolean>(false);
const [needsYouMode, setNeedsYouMode] = useState<"a" | "b" | "c">("a");
const [bellOpen, setBellOpen] = useState<boolean>(false);
const [tasksNeedsMeOnly, setTasksNeedsMeOnly] = useState<boolean>(false);
const [ticketOpenMode, setTicketOpenMode] = useState<"a" | "b" | "c">("a");
const [secretsMode, setSecretsMode] = useState<"a" | "b" | "c">("a");
const [workflowSteps, setWorkflowSteps] = useState<WorkflowStepCfg[]>(INITIAL_WORKFLOW_STEPS);
const [wfAddForStep, setWfAddForStep] = useState<string | null>(null);
const [orgSecrets, setOrgSecrets] = useState<SecretEntry[]>(INITIAL_ORG_SECRETS);
const [appSecrets, setAppSecrets] = useState<Record<SecretEnv, SecretEntry[]>>(INITIAL_APP_SECRETS);
const [orgSecRev, setOrgSecRev] = useState<Record<string, boolean>>({});
const [orgSecAdding, setOrgSecAdding] = useState<boolean>(false);
const [orgSecKey, setOrgSecKey] = useState<string>("");
const [orgSecVal, setOrgSecVal] = useState<string>("");
const [appDefaultTab, setAppDefaultTab] = useState<"prs" | "settings">("prs");
const [drawerWidthPx, setDrawerWidthPx] = useState<number | null>(null);
const [drawerResizing, setDrawerResizing] = useState<boolean>(false);
const [drawerExpanded, setDrawerExpanded] = useState<boolean>(false);
const [internalGroupOpen, setInternalGroupOpen] = useState<boolean>(true);
const [selectedInternalId, setSelectedInternalId] = useState<string>("");
const contentAreaRef = useRef<HTMLDivElement | null>(null);
const lastDrawerRef = useRef<{ kind: "pipeline"; row: PipelineRow } | { kind: "task"; task: TaskItem } | { kind: "internal"; ticket: UnifiedTicket } | null>(null);
const handleListRowKeyDown = (e: KeyboardEvent<HTMLDivElement>, onActivate: () => void) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    onActivate();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const container = e.currentTarget.closest('[data-list-container="1"]');
    if (!container) return;
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-list-row="1"]'));
    const cur = rows.indexOf(e.currentTarget);
    if (cur === -1) return;
    const next = e.key === "ArrowDown" ? Math.min(rows.length - 1, cur + 1) : Math.max(0, cur - 1);
    rows[next]?.focus();
  }
};
const [newAgentOpen, setNewAgentOpen] = useState<boolean>(false);
const [taskSrc, setTaskSrc] = useState<Partial<Record<OrgId, SourceId>>>({});
const [syncState, setSyncState] = useState<Record<string, "idle" | "syncing" | "error">>({});
const [syncedAt, setSyncedAt] = useState<Record<string, string>>({});
const [sideCollapsed, setSideCollapsed] = useState<boolean>(false);
const [folded, setFolded] = useState<Record<string, boolean>>({});
const [projectName, setProjectName] = useState<string>("");
const [screenState, setScreenState] = useState<ScreenState>("normal");
const [obStep, setObStep] = useState<number | null>(null);
const [obBusy, setObBusy] = useState<boolean>(false);
const [obErr, setObErr] = useState<boolean>(false);
const [obClaude, setObClaude] = useState<boolean>(false);
const [obOrgMode, setObOrgMode] = useState<"create" | "join">("create");
const [obOrgName, setObOrgName] = useState<string>("");
const [obRepos, setObRepos] = useState<string[]>(["lh-universe"]);
const [obSearch, setObSearch] = useState<string>("");
const [pickedProjects, setPickedProjects] = useState<string[] | null>(null);
const [connState, setConnState] = useState<Record<string, string>>({});
const [appearance, setAppearance] = useState<"System" | "Dark" | "Light">("System");
const [notif, setNotif] = useState<Record<string, boolean>>({ "Needs you gates (desktop)": true, "Stuck tickets": true, "Quota above 80%": true, "Daily digest (Slack · Próx.)": false });

useEffect(() => {
const onKey = (e: globalThis.KeyboardEvent) => {
if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
e.preventDefault();
setCmdOpen((o) => !o);
} else if (e.key === "Escape") {
setCmdOpen(false);
setResPopOpen(false);
setHeaderMachPop(false);
setBellOpen(false);
setNewTicketOpen(false);
setPrefsOpen(false);
setSelectedPipelineId(null);
setSelectedTaskId("");
setSelectedInternalId("");
setDrawerExpanded(false);
}
};
window.addEventListener("keydown", onKey);
return () => window.removeEventListener("keydown", onKey);
}, []);

useEffect(() => {
if (!drawerResizing) return;
const onMove = (e: globalThis.MouseEvent) => {
  const box = contentAreaRef.current?.getBoundingClientRect();
  if (!box) return;
  const raw = Math.round(box.right - e.clientX);
  const maxW = Math.max(420, Math.round(box.width * 0.78));
  setDrawerWidthPx(Math.max(420, Math.min(maxW, raw)));
};
const onUp = () => setDrawerResizing(false);
window.addEventListener("mousemove", onMove);
window.addEventListener("mouseup", onUp);
return () => {
  window.removeEventListener("mousemove", onMove);
  window.removeEventListener("mouseup", onUp);
};
}, [drawerResizing]);

const showToast = (msg: string) => {
setToast(msg);
};

const org = ORGS[orgId];
const orgGates = gates.filter((g) => g.org === orgId);
const pendingGates = orgGates.filter((g) => g.state === "pending");
const visibleGates = gatesFilter === "pending" ? pendingGates : orgGates;

const orgTasks = TASKS.filter((tk) => tk.org === orgId);
const curSrc: SourceId = taskSrc[orgId] || ORG_SOURCES[orgId][0];
const needsMeIds = new Set([...pendingGates.map((g) => g.ticket), ...FACTORY_PIPELINE.filter((r) => r.org === orgId && (r.statusGroup === "Stuck" || r.ci === "Failed")).map((r) => r.id)]);
const filteredTasks = orgTasks.filter((tk) => srcOfTask(tk) === curSrc).filter((tk) => {
const matchStatus = taskFilter === "All" || tk.status === taskFilter;
const matchNeeds = !tasksNeedsMeOnly || needsMeIds.has(tk.id) || tk.priority === "High";
const matchSearch = !taskSearch.trim() || tk.title.toLowerCase().includes(taskSearch.toLowerCase()) || tk.id.toLowerCase().includes(taskSearch.toLowerCase());
return matchStatus && matchNeeds && matchSearch;
});
const activeTask = mv3 && ticketOpenMode !== "c"
? (selectedTaskId ? (filteredTasks.find((tk) => tk.id === selectedTaskId) || orgTasks.find((tk) => tk.id === selectedTaskId) || null) : null)
: (filteredTasks.find((tk) => tk.id === selectedTaskId) || orgTasks.find((tk) => tk.id === selectedTaskId) || orgTasks[0]);

const orgSessions = SESSIONS.filter((s) => s.org === orgId);
const filteredSessions = orgSessions.filter((s) => agentRuntimeFilter === "all" || s.runtime === agentRuntimeFilter);
const activeSession = filteredSessions.find((s) => s.id === selectedSessionId) || orgSessions.find((s) => s.id === selectedSessionId) || orgSessions[0];

const orgAutos = autos.filter((a) => a.org === orgId);
const activeAuto = orgAutos.find((a) => a.id === selectedAutoId) || orgAutos[0];

const orgPipeline = FACTORY_PIPELINE.filter((r) => r.org === orgId);
const filteredPipeline = orgPipeline.filter((r) => {
const matchStatus = pipeFilter === "All" || r.statusGroup === pipeFilter;
const q = pipeSearch.trim().toLowerCase();
const matchSearch = !q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.pr.toLowerCase().includes(q);
return matchStatus && matchSearch;
});
const activePipeline = selectedPipelineId ? orgPipeline.find((r) => r.id === selectedPipelineId) || null : null;
const superviseRow = superviseId ? orgPipeline.find((r) => r.id === superviseId) || null : null;

useEffect(() => {
const id = setInterval(() => setPulse((p) => !p), 900);
return () => clearInterval(id);
}, []);

useEffect(() => {
if (!superviseId || supPaused || supStopped) return;
const id = setInterval(() => {
const lines = STREAM[superviseId] || STREAM.default;
const next = lines[streamTick.current % lines.length];
streamTick.current += 1;
setMirror((m) => [...m, next].slice(-16));
setElapsed((e) => e + 1);
}, 1100);
return () => clearInterval(id);
}, [superviseId, supPaused, supStopped]);

const worktreeOf = (id: string) => {
const w = TASKS.find((tk) => tk.id === id)?.worktree;
return w && w !== "cleaned" && !w.startsWith("cloud/") ? w : "wt/" + id.toLowerCase();
};
const cloudUrlOf = (r: PipelineRow) => SESSIONS.find((s) => s.id === r.sessionId)?.cloudUrl;

const startSupervise = (id: string) => {
const lines = STREAM[id] || STREAM.default;
streamTick.current = 4;
setMirror(lines.slice(0, 4));
setElapsed(0);
setSupPaused(false);
setSupStopped(false);
setTakeOver(false);
setAgentMsg("");
setSuperviseId(id);
};

const linkChip = (r: PipelineRow, l: TicketLink, compact: boolean) => {
const st: CSSProperties = {
display: "inline-flex",
alignItems: "center",
gap: 4,
padding: compact ? "0 5px" : "4px 8px",
height: compact ? 17 : undefined,
borderRadius: 5,
border: "1px solid " + t.border.default,
background: t.bg.base,
color: t.text.secondary,
fontSize: compact ? 9.5 : 11,
fontFamily: compact ? "ui-monospace, SFMono-Regular, Menlo, monospace" : undefined,
textDecoration: "none",
cursor: "pointer",
whiteSpace: "nowrap",
};
const text = compact ? l.icon : l.icon + "  " + l.label + (l.internal ? " →" : " ↗");
if (l.internal) {
return (
<button key={l.kind} type="button" title={l.label + " · " + worktreeOf(r.id)} style={st} onClick={() => openSession(r.sessionId, "Pipeline (" + r.id + ")")}>
{text}
</button>
);
}
return (
<a key={l.kind} href={l.href} target="_blank" rel="noreferrer" title={l.label + " · " + (l.href || "")} style={st}>
{text}
</a>
);
};

const renderPreview = (r: PipelineRow, tall: boolean) => {
if (r.runtime === "cloud") {
return (
<div style={{ padding: 18, borderRadius: 8, border: "1px dashed " + t.border.strong, background: t.bg.base, fontSize: 12, color: t.text.secondary, display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
<span>Live preview not available for cloud sessions — see Changes tab.</span>
<AppButton onClick={() => { setSuperviseId(null); setSelectedPipelineId(r.id); setDrawerTab("changes"); }}>Open Changes tab</AppButton>
</div>
);
}
const on = !!previewOn[r.id];
const url = "http://omars-mac-mini.tailef53cb.ts.net:" + (WORKTREE_PORT[r.id] || 5100);
const myPins = pins.filter((p) => p.ticket === r.id);
const draftPin = myPins.find((p) => !p.sent);
return (
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11 }}>
<span style={{ color: on ? t.text.success : t.text.tertiary }}>{on ? "● Hot reload · last change 12s ago" : "○ Preview stopped"}</span>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ color: t.text.tertiary, fontSize: 10.5 }}>~1 GB RAM per running preview · on demand</span>
<AppButton primary={!on} onClick={() => { setPreviewOn((p) => ({ ...p, [r.id]: !on })); showToast((on ? "Stopped" : "Started") + " preview for " + worktreeOf(r.id)); }}>
{on ? "Stop preview" : "Start preview"}
</AppButton>
</div>
</div>
<div style={{ border: "1px solid " + t.border.strong, borderRadius: 8, overflow: "hidden", background: t.bg.base }}>
<div style={{ display: "flex", alignItems: "center", gap: 6, padding: "5px 8px", borderBottom: "1px solid " + t.border.default, background: t.bg.subtle }}>
<span style={{ width: 8, height: 8, borderRadius: 4, background: t.border.strong }} />
<span style={{ width: 8, height: 8, borderRadius: 4, background: t.border.strong }} />
<span style={{ width: 8, height: 8, borderRadius: 4, background: t.border.strong }} />
<span style={{ flex: 1, marginLeft: 6, padding: "2px 8px", borderRadius: 5, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 10.5, color: t.text.secondary, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
{url}
</span>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{worktreeOf(r.id)}</span>
</div>
{on ? (
<div
data-preview-surface="true"
onClick={(e: MouseEvent<HTMLDivElement>) => {
const rect = e.currentTarget.getBoundingClientRect();
const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
setPins((ps) => [...ps.filter((p) => !(p.ticket === r.id && !p.sent)), { ticket: r.id, x, y, text: "", sent: false }]);
setPinDraft("");
}}
style={{ position: "relative", height: tall ? 260 : 210, padding: 16, cursor: "crosshair", display: "flex", flexDirection: "column", gap: 10 }}
>
<div style={{ fontSize: 13, fontWeight: 700 }}>{r.org === "lh" ? "Learning Heroes" : "Quibo"} <span style={{ fontWeight: 400, color: t.text.tertiary, fontSize: 11 }}>· local dev build</span></div>
<div style={{ padding: 12, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ fontSize: 12.5, fontWeight: 600 }}>{r.title}</div>
<div style={{ fontSize: 11, color: t.text.secondary, marginTop: 4 }}>{r.id === "ET-3541" ? "Prueba 7 días gratis · luego 29 €/mes" : "Sample render of the change under test"}</div>
<div style={{ display: "flex", gap: 6, marginTop: 10 }}>
<div style={{ height: 24, width: 110, borderRadius: 6, background: t.fill.primary }} />
<div style={{ height: 24, width: 80, borderRadius: 6, border: "1px solid " + t.border.default }} />
</div>
</div>
{r.id === "ET-3541" ? (
<div style={{ padding: "7px 10px", borderRadius: 6, background: t.fill.secondary, fontSize: 11, color: t.text.secondary }}>Tu suscripción se renueva el 29 dic 2026</div>
) : (
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
{[0, 1, 2].map((i) => (
<div key={i} style={{ height: 44, borderRadius: 6, background: t.fill.secondary }} />
))}
</div>
)}
{myPins.map((p, i) => (
<span key={i} style={{ position: "absolute", left: p.x + "%", top: p.y + "%", transform: "translate(-50%, -50%)", width: 18, height: 18, borderRadius: 9, background: p.sent ? t.text.success : t.text.warning, color: t.bg.base, fontSize: 10, fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
{i + 1}
</span>
))}
</div>
) : (
<div style={{ height: tall ? 260 : 210, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, color: t.text.tertiary }}>
Dev server not running · Start preview to boot {worktreeOf(r.id)}
</div>
)}
</div>
{on ? (
draftPin ? (
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<span style={{ fontSize: 11, color: t.text.warning, whiteSpace: "nowrap" }}>Pin {myPins.length}</span>
<input
type="text"
value={pinDraft}
onChange={(e: ChangeEvent<HTMLInputElement>) => setPinDraft(e.target.value)}
placeholder="Comment for the agent…"
style={{ flex: 1, padding: "4px 8px", borderRadius: 6, border: "1px solid " + t.border.default, background: t.bg.subtle, color: t.text.primary, fontSize: 11.5 }}
/>
<AppButton
primary
onClick={() => {
const text = pinDraft.trim() || "Please check this spot";
setPins((ps) => ps.map((p) => (p === draftPin ? { ...p, text, sent: true } : p)));
setMirror((m) => [...m, "> Omar (pin " + myPins.length + "): " + text]);
setPinDraft("");
showToast("Comment sent to " + r.agent);
}}
>
Send to agent
</AppButton>
</div>
) : (
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Click anywhere in the preview to drop a pin and comment.</div>
)
) : null}
{myPins.filter((p) => p.sent).map((p, i) => (
<div key={"s" + i} style={{ fontSize: 11, color: t.text.secondary }}>
<span style={{ color: t.text.success }}>✓</span> Pin {i + 1}: {p.text}
</div>
))}
</div>
);
};

const renderChanges = (r: PipelineRow) => {
const c = changesOf(r);
const areas = Array.from(new Set(c.files.map((f) => f.area)));
const add = c.files.reduce((s, f) => s + f.add, 0);
const del = c.files.reduce((s, f) => s + f.del, 0);
const h = { fontSize: 11.5, fontWeight: 600, color: t.text.primary } as CSSProperties;
const sub = { fontSize: 11, color: t.text.secondary, marginTop: 2, marginBottom: 6 } as CSSProperties;
return (
<div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
<div style={{ padding: "7px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 11, color: t.text.secondary, display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
<span>Generated by review agent from diff · also posted as PR comment · {c.files.length} files · +{add} −{del}</span>
{r.pr !== "—" ? (
<a href={prUrl(r) + "#issuecomment-sample"} target="_blank" rel="noreferrer" style={{ color: t.text.accent, fontSize: 11 }}>PR comment ↗</a>
) : (
<span style={{ color: t.text.tertiary }}>PR not opened yet</span>
)}
</div>
<div>
<div style={h}>(a) Changed files by area</div>
<div style={sub}>{c.filesSummary}</div>
<Diagram
direction="horizontal"
nodes={[
...areas.map((a) => ({ id: "area-" + a, label: a, kind: "terminal" as const })),
...c.files.map((f, i) => ({ id: "f" + i, label: f.path, detail: "+" + f.add + " −" + f.del })),
]}
edges={c.files.map((f, i) => ({ from: "area-" + f.area, to: "f" + i }))}
/>
</div>
<div>
<div style={h}>(b) Changed flow</div>
<div style={sub}>{c.seqSummary}</div>
<Sequence actors={c.actors} messages={c.seq} />
</div>
<div>
<div style={h}>(c) Before vs after</div>
<div style={sub}>{c.baSummary}</div>
<Diagram
direction="horizontal"
nodes={[
{ id: "B", label: "Before", kind: "terminal" as const },
...c.before.map((s, i) => ({ id: "b" + i, label: s })),
{ id: "A", label: "After", kind: "terminal" as const },
...c.after.map((s, i) => ({ id: "a" + i, label: s })),
]}
edges={[
...c.before.map((_, i) => ({ from: i === 0 ? "B" : "b" + (i - 1), to: "b" + i })),
...c.after.map((_, i) => ({ from: i === 0 ? "A" : "a" + (i - 1), to: "a" + i })),
]}
/>
</div>
<details>
<summary style={{ fontSize: 11, color: t.text.secondary, cursor: "pointer" }}>Mermaid source (as posted on the PR)</summary>
<CodeBlock language="mermaid" maxHeight={220}>{mermaidOf(c)}</CodeBlock>
</details>
</div>
);
};

const pushBack = (label: string) => {
setBackEntry({ view, label, factoryTab, ticketId: selectedPipelineId, sessionId: selectedSessionId });
};

const goBack = () => {
if (!backEntry) return;
setView(backEntry.view);
if (backEntry.factoryTab) setFactoryTab(backEntry.factoryTab);
if (backEntry.ticketId !== undefined) setSelectedPipelineId(backEntry.ticketId);
if (backEntry.sessionId) setSelectedSessionId(backEntry.sessionId);
setBackEntry(null);
};

const switchOrg = (next: OrgId) => {
setOrgId(next);
setTaskFilter("All");
setTaskSearch("");
setPipeFilter("All");
setPipeSearch("");
setSelectedPipelineId(null);
setFocusedGateId(null);
setBackEntry(null);
setTeleportNotice("");
setHoveredCostWeek(null);
setHoveredEvalWeek(null);
const firstTask = TASKS.find((tk) => tk.org === next);
if (firstTask) setSelectedTaskId(firstTask.id);
const firstSess = SESSIONS.find((s) => s.org === next);
if (firstSess) setSelectedSessionId(firstSess.id);
const firstAuto = INITIAL_AUTOS.find((a) => a.org === next);
if (firstAuto) setSelectedAutoId(firstAuto.id);
showToast("Switched organization to " + ORGS[next].name + " (" + ORGS[next].profile + ")");
};

const openTicketDetail = (ticketId: string, fromLabel: string) => {
const match = FACTORY_PIPELINE.find((r) => r.id === ticketId);
if (match && match.org !== orgId) switchOrg(match.org);
pushBack(fromLabel);
setFactoryTab("pipeline");
setSelectedPipelineId(ticketId);
setCiExpanded(true);
setView("factory");
};

const openTaskPreview = (ticketId: string, fromLabel: string) => {
const match = TASKS.find((tk) => tk.id === ticketId);
if (match) {
if (match.org !== orgId) switchOrg(match.org);
setSelectedTaskId(match.id);
setTaskFilter("All");
setTaskMode("list");
}
pushBack(fromLabel);
setView("tasks");
};

const openSession = (sessionId: string, fromLabel?: string) => {
const match = SESSIONS.find((s) => s.id === sessionId);
if (match && match.org !== orgId) switchOrg(match.org);
if (fromLabel) pushBack(fromLabel);
setAgentRuntimeFilter("all");
setSelectedSessionId(sessionId);
setTeleportNotice("");
setView("agents");
};

const openGate = (gateId: string, fromLabel: string) => {
pushBack(fromLabel);
setFocusedGateId(gateId);
setGatesFilter("pending");
setView("needs");
};

const resolveGate = (id: string, state: "approved" | "changes" | "answered", answer?: string) => {
const target = gates.find((g) => g.id === id);
setGates((prev) => prev.map((g) => (g.id === id ? { ...g, state, answer } : g)));
if (target) {
const verb = state === "approved" ? "Approved" : state === "answered" ? "Answered (" + answer + ")" : "Requested changes on";
showToast(verb + " " + target.ticket + " · Needs you count updated");
}
};

const toggleAuto = (id: string) => {
const target = autos.find((a) => a.id === id);
setAutos((prev) => prev.map((a) => (a.id === id ? { ...a, active: !a.active } : a)));
if (target) {
showToast((target.active ? "Paused " : "Resumed ") + target.name);
}
};

const navItems: { id: ViewId; label: string; icon: string; count?: number; green?: boolean; soon?: boolean }[] = [
{ id: "home", label: "Home", icon: "⌂" },
{ id: "needs", label: "Needs you", icon: "!", count: pendingGates.length },
{ id: "tasks", label: "Tasks", icon: "☰", count: org.sprint.total },
{ id: "agents", label: "Agents", icon: "▸", count: org.agentsCount, green: true },
{ id: "factory", label: pipelineLabel, icon: "⇉", count: orgPipeline.length },
{ id: "apps", label: "Apps", icon: "◫", count: orgId === "lh" ? MV_APPS.length : org.repos.length },
{ id: "automations", label: "Automations", icon: "↻", count: orgAutos.length },
{ id: "accounts", label: "Accounts & Quotas", icon: "◔", soon: true },
...(mv2 && !mv3 ? [{ id: "settings" as ViewId, label: "Connectors", icon: "⚯" }] : []),
];

const statusColor = (status: TaskItem["status"]) => {
if (status === "Done") return t.text.success;
if (status === "Review" || status === "To test" || status === "In progress") return t.text.warning;
if (status === "To be deployed") return t.text.accent;
return t.text.tertiary;
};

const priorityTone = (p: TaskItem["priority"]): "danger" | "warning" | "neutral" => {
if (p === "High") return "danger";
if (p === "Medium") return "warning";
return "neutral";
};

const totalBar = org.sprint.total || 1;
const donePct = Math.round((org.sprint.done / totalBar) * 100);
const progPct = Math.round((org.sprint.inProgress / totalBar) * 100);
const revPct = Math.round((org.sprint.review / totalBar) * 100);

const cmdQ = cmdQuery.trim().toLowerCase();
const cmdTickets = FACTORY_PIPELINE.filter(
(r) => !cmdQ || r.id.toLowerCase().includes(cmdQ) || r.title.toLowerCase().includes(cmdQ) || r.pr.toLowerCase().includes(cmdQ)
).slice(0, 5);
const cmdSessions = SESSIONS.filter(
(s) => !cmdQ || s.name.toLowerCase().includes(cmdQ) || s.ticket.toLowerCase().includes(cmdQ) || s.repo.toLowerCase().includes(cmdQ)
).slice(0, 4);

const costSeries = FACTORY_COST_WEEKS[orgId][costRange];
const evalSeries = FACTORY_EVAL_TREND[orgId][evalRange];

const ORCA_TAB_META: Record<string, { title: string; subtitle: string; fromOrca?: string; rows: [string, string][] }> = {
  "agents-cfg": { title: "Agents", subtitle: "Default launch surface, permissions and model choices for new agents.", rows: [["Default launch surface", "Chat UI"], ["Default agent", "Claude Code"], ["Auto-start in worktree", "Enabled"]] },
  "bots-cfg": { title: "Bots", subtitle: "Local and remote background bots with Home Chat, automations, Slack connectors, memory and soul files.", fromOrca: "From Orca (BotsSettingsPane.tsx): enables local & remote bots that receive messages (including Slack), run automations, and keep their own files, memory (BotMemoryPanel) and soul (BotSoulEditor). Turning off hides bots while preserving data.", rows: [["Enable bots", "On (local & remote)"], ["Queue follow-ups while working", "Wait until finished (Slack unaffected)"], ["Memory & Soul", "Per-bot MEMORY.md & SOUL.md"], ["Connectors", "Slack · Home Chat · Automations"]] },
  "chat-voice": { title: "Chat & voice", subtitle: "Built-in speech-to-text dictation in any pane, local or cloud transcription, and optional AI cleanup.", fromOrca: "From Orca (VoiceDictationSettings.tsx & speech/model-catalog.ts): press shortcut in any pane (tap to start/stop, or hold while talking). Supports local models (Parakeet TDT 0.6B, Whisper Tiny, Whisper Large v3 Turbo, Zipformer, SenseVoice, Nemotron ASR) and cloud models (OpenAI gpt-transcribe & OpenAI-compatible endpoints), plus AI dictation cleanup.", rows: [["Dictation", "Enabled · tap or hold shortcut in any pane"], ["Local speech models", "Parakeet TDT 0.6B v3 · Whisper Large v3 Turbo"], ["Cloud transcription", "OpenAI gpt-transcribe / OpenAI-compatible"], ["AI dictation cleanup", "Optional post-processing"], ["Send message", "Enter (Shift+Enter newline)"]] },
  "orchestration": { title: "Orchestration", subtitle: "Concurrency limits and worktree pooling for parallel runs.", rows: [["Max parallel workers (Mac mini)", "8"], ["Worktree cleanup", "After PR merge"], ["Claude Cloud spillover", "When local >= 6 workers"]] },
  "automations-cfg": { title: "Automations", subtitle: "Scheduled runs, triggers and catch-up policy.", rows: [["Catch-up on wake", "Enabled"], ["Quiet hours", "None"], ["Log retention", "30 days"]] },
  "browser-use": { title: "Browser & computer use", subtitle: "Built-in browser settings and macOS desktop control permissions for agents.", fromOrca: "From Orca (BrowserPane.tsx & ComputerUsePane.tsx): combines built-in browser preferences (home page, search engine, zoom, memory saver, site permissions, remote browsing) with macOS Computer Use permissions (Accessibility to read app UI trees & act; Screenshots to inspect visual state).", rows: [["Built-in browser", "Home page · Search engine · Memory saver"], ["Remote browsing", "Enabled over paired hosts"], ["macOS Accessibility", "Granted (read UI trees & perform actions)"], ["macOS Screenshots", "Granted (capture windows for visual inspection)"]] },
  "skills-mcp": { title: "Skills & MCP", subtitle: "Installed skills and Model Context Protocol servers.", rows: [["Installed skills", "12 active"], ["MCP servers", "GitHub · Notion · Tailscale"]] },
  "mobile": { title: "Mobile", subtitle: "Pair an iOS or Android client over Tailscale.", rows: [["Paired devices", "0 paired"], ["Push notifications", "Needs pairing"]] },
  "integrations-orca": { title: "Integrations (Personal)", subtitle: "Your personal OAuth connections shared across workspaces.", rows: [["GitHub (omarjesusperezortiz)", "Connected"], ["Linear / Jira (personal)", "Not connected"]] },
  "sharing": { title: "Sharing", subtitle: "Share bot links and read-only session snapshots.", rows: [["Bot share links", "Disabled by default"], ["Require approval on import", "Always"]] },
  "workspaces-input": { title: "Workspaces & input", subtitle: "Default repo root, editor command and IME behavior.", rows: [["Default root", "~/projects"], ["Open in editor", "Cursor"], ["Branch prefix", "quibo/"]] },
  "terminal": { title: "Terminal", subtitle: "Shell, font size and scrollback for embedded terminals.", rows: [["Shell", "/bin/zsh"], ["Font", "JetBrains Mono · 12px"], ["Scrollback", "10,000 lines"]] },
  "git-review": { title: "Git & review", subtitle: "Diff layout, commit signing and PR review helpers.", rows: [["Diff view", "Split"], ["Auto-fetch", "Every 5 min"], ["Upstream sync strategy", "Merge commit (never squash)"]] },
  "shortcuts": { title: "Keyboard shortcuts", subtitle: "Global and navigation shortcuts.", rows: [["Jump to anything", "⌘K"], ["Switch organization", "⌘1–9"], ["New bot", "⌘N"], ["Open Pipeline", "G then P"], ["Search tickets", "/"]] },
};

const renderSettingsPane = () => (
<>
{settingsTab === "account" ? (
<DeckCard title={"Profile · " + org.name}>
<div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 10 }}>
<span style={{ width: 40, height: 40, borderRadius: 20, border: "1px solid " + t.border.strong, display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 15 }}>O</span>
<div><div style={{ fontSize: 14, fontWeight: 600 }}>Omar Perez Ortiz</div><div style={{ fontSize: 11.5, color: t.text.tertiary }}>Signed in to {org.name} as {linkedEmails[orgId]} · Europe/Madrid</div></div>
</div>
{[["Organization session", org.name + " (" + linkedEmails[orgId] + ")"], ["AI provider profile", org.profile + " (isolated per org)"], ["Local app preferences", "Stored on this computer (no login needed)"], ["Default host", "Mac mini (This computer)"]].map(([k, v]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "5px 0", borderBottom: "1px solid " + t.border.subtle }}><span style={{ color: t.text.tertiary }}>{k}</span><span>{v}</span></div>
))}
<div style={{ marginTop: 10, display: "flex", gap: 6 }}>
<AppButton onClick={() => { setSettingsModalOpen(false); setOrgSignInStep("email"); setOrgSignInEmail(""); setOrgSignInOpen(true); }}>+ Sign in to another org</AppButton>
<AppButton onClick={() => { setSettingsModalOpen(false); setAccountBOpen(true); }}>Compare Option B (1 Quibo account) →</AppButton>
</div>
</DeckCard>
) : null}
{settingsTab === "orgs" ? (
<DeckCard title="All organizations">
{(Object.keys(ORGS) as OrgId[]).map((id) => (
<div key={id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "7px 0", borderBottom: "1px solid " + t.border.subtle }}>
<span>{ORGS[id].name} <span style={{ color: t.text.tertiary }}>· {ORGS[id].db}</span></span>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>{id === orgId ? <StatusPill tone="success">Current</StatusPill> : <AppButton onClick={() => switchOrg(id)}>Switch</AppButton>}</div>
</div>
))}
</DeckCard>
) : null}
{settingsTab === "org" || settingsTab === "rbac" ? (
<DeckCard title={settingsTab === "org" ? "Organization · " + org.name : "Members & roles · " + org.name}>
{(settingsTab === "org"
  ? [["Name", org.name], ["Database", org.db], ["AI provider profile", org.profile + " (isolated)"], ["Repositories", org.repos.map((r) => r.name).join(", ")]]
  : [["Omar Perez Ortiz", "Owner · can approve specs, merges & deploys"], ["LH Tech Lead", "Reviewer · can approve specs (sample)"], ["quibo-bot", "Automation · opens PRs, never merges"]]
).map(([k, v]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "6px 0", borderBottom: "1px solid " + t.border.subtle }}><span style={{ color: t.text.tertiary }}>{k}</span><span>{v}</span></div>
))}
{settingsTab === "rbac" ? <div style={{ marginTop: 8 }}><AppButton onClick={() => showToast("Invite link copied (sample)")}>+ Invite member</AppButton></div> : null}
</DeckCard>
) : null}
{settingsTab === "budgets" ? (
<DeckCard title={"Budgets · " + org.name}>
{[["Monthly spend cap", "$400 / mo"], ["Current month", "$142.80 (36%)"], ["Per-ticket soft limit", "$12.00 (pauses at Gate)"], ["Alert threshold", "80% · notify in Needs you"]].map(([k, v]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "6px 0", borderBottom: "1px solid " + t.border.subtle }}><span style={{ color: t.text.tertiary }}>{k}</span><span>{v}</span></div>
))}
<div style={{ marginTop: 8 }}><AppButton onClick={() => { setSettingsModalOpen(false); setView("accounts"); }}>Open Quotas →</AppButton></div>
</DeckCard>
) : null}
{settingsTab === "integrations" ? (
<DeckCard title={"Integrations · " + org.name}>
{CONNECTORS.map((cn, ci) => {
const st = connState[cn.id] || cn.initial;
const grp = cn.id === "slack" ? "CHAT & NOTIFICATIONS" : "TICKET SOURCES & CODE";
const head = ci === 0 || (CONNECTORS[ci - 1].id === "slack") !== (cn.id === "slack") ? <div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", margin: "8px 0 4px" }}>{grp}{cn.id === "slack" ? "" : " · Notion, Jira, GitHub Issues"}</div> : null;
return (
<div key={cn.id}>{head}<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "7px 10px", marginBottom: 6, borderRadius: 7, background: t.bg.base, border: "1px solid " + (st === "error" ? t.text.danger : connHL === cn.id ? t.text.accent : t.border.subtle), boxShadow: connHL === cn.id ? "0 0 0 2px " + t.fill.secondary : "none" }} data-conn={cn.id}>
<div><div>{cn.name}</div><div style={{ fontSize: 10.5, color: st === "error" ? t.text.danger : t.text.tertiary }}>{st === "error" ? "Token expired — reconnect to resume sync" : cn.hint}</div></div>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
{cn.soon ? <SoonBadge label="Próx." /> : null}
<StatusPill tone={st === "connected" ? "success" : st === "error" ? "danger" : st === "connecting" ? "warning" : "neutral"}>{st === "connected" ? "Connected" : st === "error" ? "Error" : st === "connecting" ? "Connecting…" : "Not connected"}</StatusPill>
{cn.soon ? null : <AppButton onClick={() => { setConnState((p) => ({ ...p, [cn.id]: "connecting" })); setTimeout(() => setConnState((p) => ({ ...p, [cn.id]: st === "connected" ? "off" : "connected" })), 900); }}>{st === "connected" ? "Disconnect" : st === "error" ? "Reconnect" : "Connect"}</AppButton>}
</div>
</div>
</div>
);
})}
</DeckCard>
) : null}
{settingsTab === "profiles" ? (
<DeckCard title="AI Provider Accounts">
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 8 }}>Orca provider accounts (Claude, Codex, Gemini). Quibo stores each org's credentials in an isolated profile.</div>
{[
  ["Claude · Personal Max", "personal · active for Quibo", "Connected", "success"],
  ["Claude · LH Enterprise", "lh-prod · active for Learning Heroes", "Connected", "success"],
  ["Claude Cloud (claude.ai/code)", "cloud-lh · remote spillover", "Connected", "success"],
  ["OpenAI Codex", "o3 / codex-cli", "Not signed in", "neutral"],
  ["Google Gemini", "gemini-2.5-pro", "Not signed in", "neutral"],
].map(([name, detail, status, tone]) => (
<div key={name} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "7px 0", borderBottom: "1px solid " + t.border.subtle }}>
<span>{name} <span style={{ color: t.text.tertiary }}>· {detail}</span></span>
<StatusPill tone={tone as "success" | "neutral"}>{status}</StatusPill>
</div>
))}
<div style={{ marginTop: 8, display: "flex", gap: 6 }}><AppButton onClick={() => showToast("Add provider account (sample)")}>+ Add account</AppButton><AppButton onClick={() => { setSettingsModalOpen(false); pushBack("Settings"); setView("accounts"); }}>Quotas →</AppButton></div>
</DeckCard>
) : null}
{settingsTab === "machines" ? (() => {
const mList = ORG_MACHINES[orgId];
const onlineCnt = mList.filter((m) => m.online).length;
return (
<DeckCard title={"Remote hosts · " + org.name + " (" + onlineCnt + "/" + mList.length + " online)"} actionLabel="All Hosts →" onAction={() => { setSettingsModalOpen(false); pushBack("Settings"); setView("machines"); }}>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 8 }}>Orca Remote hosts (Tailscale-style live status), scoped to {org.name}. Agents pick where to run via the Host picker (default: Engine host).</div>
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
{mList.map((m) => (
<div key={m.id} data-host-row={m.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 8, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<div style={{ display: "flex", alignItems: "flex-start", gap: 9, minWidth: 0 }}>
<span title={m.online ? "Online" : "Offline"} style={{ width: 9, height: 9, borderRadius: 5, marginTop: 4, flex: "none", background: m.online ? t.text.success : t.text.tertiary, opacity: m.online ? 1 : 0.45 }} />
<div style={{ minWidth: 0 }}>
<div style={{ fontSize: 12.5, fontWeight: 600, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span>{m.name}</span>
<StatusPill tone={m.role === "Engine host" ? "accent" : "neutral"}>{m.role}</StatusPill>
</div>
<div style={{ fontSize: 11, color: t.text.tertiary, marginTop: 2 }}>{m.addr} · {m.lastSeen}</div>
<div style={{ fontSize: 11, color: t.text.secondary, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>CPU {m.cpu} · RAM {m.ram} · Workers {m.workers}</div>
</div>
</div>
<StatusPill tone={m.online ? "success" : "neutral"}>{m.online ? "Online" : "Offline"}</StatusPill>
</div>
))}
</div>
<div style={{ marginTop: 10, display: "flex", gap: 6 }}><AppButton onClick={() => showToast("Pair remote host over Tailscale or SSH (sample)")}>+ Pair machine (Tailscale / SSH)</AppButton></div>
</DeckCard>
);
})() : null}
{settingsTab === "appearance" ? (
<DeckCard title="Appearance">
<div style={{ display: "flex", gap: 6, marginBottom: 10 }}>{(["System", "Dark", "Light"] as const).map((m) => (<button key={m} type="button" onClick={() => setAppearance(m)} style={{ padding: "5px 12px", borderRadius: 6, fontSize: 12, cursor: "pointer", border: "1px solid " + (appearance === m ? t.border.strong : t.border.subtle), background: appearance === m ? t.fill.secondary : "transparent", color: t.text.primary }}>{m}</button>))}</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 12 }}>Density: Comfortable · Sidebar: {sideCollapsed ? "Collapsed" : "Expanded"} (toggle with « in the sidebar)</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 10 }}>
<div style={{ fontSize: 11, fontWeight: 600, color: t.text.secondary, marginBottom: 6 }}>Status bar</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
<div>
<div>Resource usage (CPU % · RAM free)</div>
<div style={{ fontSize: 11, color: t.text.tertiary }}>Orca bottom status bar indicator with per-machine popover</div>
</div>
<button type="button" data-toggle-statusbar-res="1" onClick={() => { setStatusBarResOn((v) => !v); setResPopOpen(false); }} style={{ fontSize: 11, padding: "3px 10px", borderRadius: 6, border: "1px solid " + t.border.default, background: statusBarResOn ? t.fill.successSubtle : "transparent", color: statusBarResOn ? t.text.success : t.text.tertiary, cursor: "pointer" }}>{statusBarResOn ? "On" : "Off"}</button>
</div>
</div>
</DeckCard>
) : null}
{settingsTab === "workflows" ? (
<div data-workflow-editor="1">
<DeckCard title={"Ticket workflow · " + org.name} badge={<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{workflowSteps.length} stages · multi-agent steps</span>}>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 10 }}>Assign one or more agents per step and choose whether they run in parallel or sequentially.</div>
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{workflowSteps.map((step, idx) => (
<div key={step.id} data-wf-step={step.id} style={{ padding: "9px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, display: "flex", flexDirection: "column", gap: 7 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
<span style={{ fontSize: 10.5, color: t.text.tertiary, fontVariantNumeric: "tabular-nums" }}>{idx + 1}.</span>
<strong style={{ fontSize: 12.5 }}>{step.name}</strong>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{step.agents.length} agent{step.agents.length === 1 ? "" : "s"}</span>
</div>
<div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
{step.agents.length > 1 ? (
<button
  type="button"
  data-wf-mode={step.id}
  onClick={() => setWorkflowSteps((prev) => prev.map((s) => s.id === step.id ? { ...s, mode: s.mode === "parallel" ? "sequential" : "parallel" } : s))}
  style={{ padding: "2px 8px", borderRadius: 999, border: "1px solid " + (step.mode === "parallel" ? t.border.strong : t.border.subtle), background: step.mode === "parallel" ? t.fill.secondary : "transparent", color: t.text.primary, fontSize: 10.5, cursor: "pointer" }}
>
{step.mode === "parallel" ? "⇉ Parallel" : "→ Sequential"}
</button>
) : null}
<button
  type="button"
  data-wf-add={step.id}
  onClick={() => setWfAddForStep(wfAddForStep === step.id ? null : step.id)}
  style={{ padding: "2px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: "transparent", color: t.text.secondary, fontSize: 10.5, cursor: "pointer" }}
>
+ Add agent to step
</button>
</div>
</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
{step.agents.map((ag, aIdx) => (
<span key={ag} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 11.5 }}>
<HarnessIcon harness={harnessOf(ag)} size={12} />
<span>{ag}</span>
{step.agents.length > 1 ? (
<button type="button" onClick={() => setWorkflowSteps((prev) => prev.map((s) => s.id === step.id ? { ...s, agents: s.agents.filter((x) => x !== ag) } : s))} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}>×</button>
) : null}
</span>
{aIdx < step.agents.length - 1 ? <span style={{ fontSize: 10, color: t.text.tertiary }}>{step.mode === "parallel" ? "+" : "→"}</span> : null}
</span>
))}
</div>
{wfAddForStep === step.id ? (
<div style={{ display: "flex", gap: 5, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid " + t.border.subtle }}>
{WORKFLOW_AGENT_POOL.filter((cand) => !step.agents.includes(cand)).map((cand) => (
<button
  key={cand}
  type="button"
  onClick={() => { setWorkflowSteps((prev) => prev.map((s) => s.id === step.id ? { ...s, agents: [...s.agents, cand], mode: s.agents.length >= 1 ? "parallel" : s.mode } : s)); setWfAddForStep(null); }}
  style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 7px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, color: t.text.secondary, fontSize: 11, cursor: "pointer" }}
>
<HarnessIcon harness={harnessOf(cand)} size={11} /> + {cand}
</button>
))}
</div>
) : null}
</div>
))}
</div>
</DeckCard>
</div>
) : null}
{settingsTab === "secrets" ? (
<div data-org-secrets="1">
<DeckCard
  title={"Organization secrets · " + org.name}
  badge={<span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>Built on Orca Project Secrets</span>}
  actionLabel={orgSecAdding ? "Cancel" : "+ Add org secret"}
  onAction={() => setOrgSecAdding(!orgSecAdding)}
>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 8 }}>
Shared across all apps in {org.name} (test accounts, Notion, Slack tokens). Values are masked, stored in Quibo DB / OS Keychain (never in git), and injected into agent runs.
{secretsMode === "a" ? " Apps can override any key per environment in App › Settings › Secrets." : secretsMode === "b" ? " (D12 Option B active: app-only secrets.)" : " (D12 Option C active: org-only secrets.)"}
</div>
{orgSecAdding ? (
<div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
<input value={orgSecKey} onChange={(e: ChangeEvent<HTMLInputElement>) => setOrgSecKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} placeholder="ORG_SECRET_NAME" style={{ width: 170, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, fontSize: 11.5, fontFamily: "ui-monospace, monospace" }} />
<input value={orgSecVal} onChange={(e: ChangeEvent<HTMLInputElement>) => setOrgSecVal(e.target.value)} placeholder="Secret value (sealed locally)" style={{ flex: 1, minWidth: 160, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, fontSize: 11.5 }} />
<AppButton primary onClick={() => { if (orgSecKey.trim() && orgSecVal.trim()) { setOrgSecrets((p) => [...p, { key: orgSecKey.trim(), value: orgSecVal.trim(), provider: "Keychain" }]); setOrgSecKey(""); setOrgSecVal(""); setOrgSecAdding(false); showToast("Saved org secret"); } }}>Save</AppButton>
</div>
) : null}
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
{orgSecrets.map((s) => {
const shown = Boolean(orgSecRev[s.key]);
return (
<div key={s.key} style={{ display: "grid", gridTemplateColumns: "minmax(150px, 1.2fr) 1fr auto auto", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, fontSize: 11.5 }}>
<span style={{ fontFamily: "ui-monospace, monospace", fontWeight: 600 }}>{s.key}</span>
<span style={{ fontFamily: "ui-monospace, monospace", color: t.text.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shown ? s.value : "••••••••••••"}</span>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{s.provider}</span>
<button type="button" onClick={() => setOrgSecRev((p) => ({ ...p, [s.key]: !shown }))} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 5, padding: "2px 6px", fontSize: 10, color: t.text.secondary, cursor: "pointer" }}>{shown ? "Hide" : "Reveal"}</button>
</div>
);
})}
</div>
<div style={{ marginTop: 10, padding: "7px 9px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, fontSize: 11, color: t.text.tertiary }}>
<strong style={{ color: t.text.secondary }}>From Orca:</strong> Orca's <code>ProjectSecretsSection</code> supports local sealed secrets, 1Password (<code>op://</code>), AWS Secrets Manager and <code>.env</code> block paste per repo. Quibo adds this Org-level layer and per-environment App tabs on top.
</div>
</DeckCard>
</div>
) : null}
{settingsTab === "notifications" ? (
<DeckCard title="Notifications">
{Object.keys(notif).map((k) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "6px 0", borderBottom: "1px solid " + t.border.subtle }}>
<span>{k}</span>
<button type="button" onClick={() => setNotif((p) => ({ ...p, [k]: !p[k] }))} style={{ width: 34, height: 18, borderRadius: 9, border: "1px solid " + t.border.default, background: notif[k] ? t.fill.successSubtle : t.fill.secondary, cursor: "pointer", position: "relative" }}><span style={{ position: "absolute", top: 2, left: notif[k] ? 17 : 2, width: 12, height: 12, borderRadius: 6, background: notif[k] ? t.text.success : t.text.tertiary }} /></button>
</div>
))}
</DeckCard>
) : null}
{settingsTab === "privacy" ? (
<DeckCard title="Privacy & security">
{[["Credential storage", "OS Keychain (isolated per org profile)"], ["Telemetry", "Off"], ["Human gates for merges & deploys", "Required"], ["About", "Quibo v0.9 · Orca runtime v2.14 (wrapped)"]].map(([k, v]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "6px 0", borderBottom: "1px solid " + t.border.subtle }}><span style={{ color: t.text.tertiary }}>{k}</span><span>{v}</span></div>
))}
</DeckCard>
) : null}
{ORCA_TAB_META[settingsTab] ? (
<DeckCard title={ORCA_TAB_META[settingsTab].title} badge={ORCA_TAB_META[settingsTab].fromOrca ? <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary }}>From Orca</span> : undefined}>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginBottom: 8 }}>{ORCA_TAB_META[settingsTab].subtitle}</div>
{ORCA_TAB_META[settingsTab].fromOrca ? (
<div data-from-orca-note="1" style={{ fontSize: 11, color: t.text.secondary, padding: "7px 9px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, marginBottom: 8, lineHeight: 1.45 }}>
{ORCA_TAB_META[settingsTab].fromOrca}
</div>
) : null}
{ORCA_TAB_META[settingsTab].rows.map(([k, v]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "6px 0", borderBottom: "1px solid " + t.border.subtle }}><span style={{ color: t.text.tertiary }}>{k}</span><span>{v}</span></div>
))}
</DeckCard>
) : null}
</>
);

const handleProposalPreview = (action: string) => {
  setSettingsModalOpen(false);
  setNewAgentOpen(false);
  setOrgSignInOpen(false);
  setAccountBOpen(false);
  setOrgMenu(false);
  setMeMenu(false);
  if (action === "model-v2") { setPropModel("v2"); setView("home"); }
  else if (action === "model-v3") { setPropModel("v3"); setView("home"); }
  else if (action === "settings-v2") { setPropModel("v2"); setSettingsTab("profiles"); setView("settings"); }
  else if (action === "settings-v3-personal") { setPropModel("v3"); setSettingsScope("you"); setSettingsTab("profiles"); setSettingsModalOpen(true); }
  else if (action === "agent-memory") { setAgentId("security"); setView("agentchat"); }
  else if (action === "signin-org") { setPropModel("v3"); setOrgSignInStep("email"); setOrgSignInEmail(""); setOrgSignInOpen(true); }
  else if (action === "account-b") { setPropModel("v3"); setAccountBOpen(true); }
  else if (action === "tickets-unified") { setPropModel("v3"); setShowInternalInTasks(true); setView("tasks"); }
  else if (action === "tickets-internal") { setPropModel("v3"); setShowInternalInTasks(true); setUSelectedId("QB-I-12"); setView("tasks"); }
  else if (action === "name-pipeline") { setPropModel("v3"); setPipelineLabel("Pipeline"); setView("factory"); }
  else if (action === "name-workflows") { setPropModel("v3"); setPipelineLabel("Workflows"); setView("factory"); }
  else if (action === "name-runs") { setPropModel("v3"); setPipelineLabel("Runs"); setView("factory"); }
  else if (action === "ob-connectors") { setPropModel("v3"); setObStep(3); }
  else if (action === "ob-repos") { setPropModel("v3"); setObStep(4); }
  else if (action === "agents-a") { setPropModel("v3"); setAgentsLayout("a"); setView("agents"); }
  else if (action === "agents-b") { setPropModel("v3"); setAgentsLayout("b"); setView("agents"); }
  else if (action === "agents-c") { setPropModel("v3"); setAgentsLayout("c"); setView("agents"); }
  else if (action === "d8-a") { setPropModel("v3"); setMachinesMode("a"); setHeaderMachPop(false); setSettingsScope("org"); setSettingsTab("machines"); setSettingsModalOpen(true); }
  else if (action === "d8-b") { setPropModel("v3"); setMachinesMode("b"); setHeaderMachPop(false); setSettingsScope("you"); setSettingsTab("machines"); setSettingsModalOpen(true); }
  else if (action === "d8-c") { setPropModel("v3"); setMachinesMode("c"); setHeaderMachPop(true); setView("home"); }
  else if (action === "d9-a") { setPropModel("v3"); setResMode("a"); setStatusBarResOn(true); setResPopOpen(true); setHeaderMachPop(false); setView("home"); }
  else if (action === "d9-b") { setPropModel("v3"); setResMode("b"); setResPopOpen(false); setHeaderMachPop(false); setView("home"); }
  else if (action === "d9-c") { setPropModel("v3"); setResMode("c"); setResPopOpen(false); setHeaderMachPop(false); setView("home"); }
  if (action === "d10-a") { setPropModel("v3"); setNeedsYouMode("a"); setTasksNeedsMeOnly(false); setView("home"); setBellOpen(true); return; }
  if (action === "d10-b") { setPropModel("v3"); setNeedsYouMode("b"); setBellOpen(false); setTasksNeedsMeOnly(true); setView("tasks"); return; }
  if (action === "d10-c") { setPropModel("v3"); setNeedsYouMode("c"); setBellOpen(false); setTasksNeedsMeOnly(false); setView("needs"); return; }
  if (action === "d11-a") { setPropModel("v3"); setTicketOpenMode("a"); setView("factory"); setFactoryTab("pipeline"); setSuperviseId(null); setSelectedPipelineId(orgPipeline[0]?.id || "ET-3601"); return; }
  if (action === "d11-b") { setPropModel("v3"); setTicketOpenMode("b"); setView("factory"); setFactoryTab("pipeline"); setSuperviseId(null); setSelectedPipelineId(orgPipeline[0]?.id || "ET-3601"); return; }
  if (action === "d11-c") { setPropModel("v3"); setTicketOpenMode("c"); setView("factory"); setFactoryTab("pipeline"); setSuperviseId(null); setSelectedPipelineId(orgPipeline[0]?.id || "ET-3601"); return; }
  if (action === "d12-a") { setPropModel("v3"); setSecretsMode("a"); openOrgSettings("secrets"); return; }
  if (action === "d12-b") { setPropModel("v3"); setSecretsMode("b"); setAppDefaultTab("settings"); setProjectName(orgId === "lh" ? MV_APPS[0].id : org.repos[0]?.name || "lh-universe"); setView("project"); return; }
  if (action === "d12-c") { setPropModel("v3"); setSecretsMode("c"); openOrgSettings("secrets"); return; }
};
return (
<Page
title="Prototipo clicable de Quibo"
width="full"
summary="Prototipo interactivo alineado con la app real del 22 dic 2026: layout B (Command Deck), org rail fijo, All Machines, Agents agrupados por estado, Pipeline (Board con detalle de ticket, Costs, Self-evals, Health), proyectos, bots, Settings completo, onboarding y paleta ⌘K."
>
<Section
heading="1. Prototipo interactivo"
caption="Todo es clicable: filas de Pipeline → detalle de ticket → Open terminal → Agents; Home → Needs you / Tasks filtradas / Automations; paleta ⌘K; cambio de org QB/LH."
>
<div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8, fontSize: 11.5, color: t.text.tertiary }}>
<span>Prototype controls:</span>
<AppButton onClick={() => { setObStep(0); setObClaude(false); setObErr(false); }}>Show onboarding</AppButton>
<AppButton primary={showProps} onClick={() => setShowProps(!showProps)}>{showProps ? "← Back to prototype" : "Proposals"}</AppButton>
{showProps ? <span style={{ display: "inline-flex", border: "1px solid " + t.border.default, borderRadius: 7, overflow: "hidden" }}>{(["v2", "v3"] as const).map((m) => <button key={m} type="button" onClick={() => { setPropModel(m); setView("home"); }} style={{ padding: "3px 10px", fontSize: 11.5, border: "none", cursor: "pointer", background: propModel === m ? t.fill.secondary : "transparent", color: propModel === m ? t.text.primary : t.text.tertiary }}>Model {m.slice(1)}</button>)}</span> : null}
<span style={{ marginLeft: 6 }}>Screen state:</span>
{(["normal", "empty", "loading", "error"] as ScreenState[]).map((s) => (<button key={s} type="button" onClick={() => setScreenState(s)} style={{ padding: "3px 10px", borderRadius: 6, fontSize: 11.5, cursor: "pointer", textTransform: "capitalize", border: "1px solid " + (screenState === s ? t.border.strong : t.border.subtle), background: screenState === s ? t.fill.secondary : "transparent", color: t.text.primary }}>{s}</button>))}
</div>
{showProps ? <div data-proposal="MV2" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", marginBottom: 8, borderRadius: 8, border: "1px solid " + t.border.strong, background: t.bg.subtle }}><span style={{ fontSize: 15, fontWeight: 700 }}>{mv3 ? "Proposal · Model v3 (Slack-style, not final)" : "Proposal · Model v2 (not final)"}</span><span style={{ fontSize: 11.5, color: t.text.tertiary }}>Full app with the new structure: Agents · Tickets · Pipeline · Apps · Automations · Connectors. Other proposals below.</span></div> : null}
<div
style={{
position: "relative",
border: "1px solid " + t.border.default,
borderRadius: 12,
overflow: "hidden",
background: t.bg.base,
color: t.text.primary,
display: "flex",
flexDirection: "column",
minHeight: 700,

}}
>
{obStep !== null ? (
<div style={{ position: "absolute", inset: 0, zIndex: 30, background: t.bg.base, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, gap: 16 }}>
<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", justifyContent: "center" }}>
{OB_STEPS.map((s, i) => (<span key={s} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + (i === obStep ? t.border.strong : t.border.subtle), color: i < obStep ? t.text.success : i === obStep ? t.text.primary : t.text.tertiary }}>{i < obStep ? "✓ " : (i + 1) + ". "}{mv2 && s === "Projects" ? "Apps" : s}</span>))}
</div>
<div style={{ width: 460, maxWidth: "100%", border: "1px solid " + t.border.default, borderRadius: 12, background: t.bg.subtle, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
{obStep === 0 ? (<><div style={{ fontSize: 20, fontWeight: 700 }}>Welcome to Quibo</div><div style={{ fontSize: 12.5, color: t.text.secondary, lineHeight: 1.5 }}>Your software factory: tickets from Notion, Jira or GitHub become agent runs on your Mac mini or in Claude Cloud. You approve specs and merges.</div><div style={{ fontSize: 11.5, color: t.text.tertiary }}>Setup takes about 3 minutes.</div></>) : null}
{obStep === 1 ? (<><div style={{ fontSize: 16, fontWeight: 600 }}>Connect your Claude account</div><div style={{ fontSize: 12, color: t.text.secondary }}>Agents run with your Claude subscription. Quibo never stores your password.</div>
{obBusy ? <div style={{ fontSize: 12, color: t.text.tertiary }}>Waiting for Claude sign-in in your browser…</div> : obErr ? (<div style={{ padding: 10, borderRadius: 8, border: "1px solid " + t.text.danger, fontSize: 12, color: t.text.danger }}>Sign-in was cancelled or timed out. <button type="button" onClick={() => setObErr(false)} style={{ marginLeft: 6, background: "transparent", border: "1px solid " + t.text.danger, color: t.text.danger, borderRadius: 5, cursor: "pointer", fontSize: 11 }}>Try again</button></div>) : obClaude ? <StatusPill tone="success">✓ Connected · personal (Max)</StatusPill> : (
<div style={{ display: "flex", gap: 6 }}><AppButton primary onClick={() => { setObBusy(true); setTimeout(() => { setObBusy(false); setObClaude(true); }, 900); }}>Sign in with Claude</AppButton><AppButton onClick={() => setObErr(true)}>Simulate error</AppButton></div>)}</>) : null}
{obStep === 2 ? (<><div style={{ fontSize: 16, fontWeight: 600 }}>Create or join an organization</div><div style={{ fontSize: 12, color: t.text.secondary }}>Each org has its own projects, members and Postgres database.</div>
<div style={{ display: "flex", gap: 6 }}>{(["create", "join"] as const).map((m) => (<button key={m} type="button" onClick={() => setObOrgMode(m)} style={{ flex: 1, padding: 8, borderRadius: 7, fontSize: 12, cursor: "pointer", border: "1px solid " + (obOrgMode === m ? t.border.strong : t.border.subtle), background: obOrgMode === m ? t.fill.secondary : "transparent", color: t.text.primary }}>{m === "create" ? "Create new org" : "Join with invite"}</button>))}</div>
<input value={obOrgName} onChange={(e) => setObOrgName(e.target.value)} placeholder={obOrgMode === "create" ? "Organization name" : "Paste invite link"} style={{ padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12 }} /></>) : null}
{obStep === 3 ? (
<div data-ob-step="connectors" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
<div><div style={{ fontSize: 16, fontWeight: 600 }}>Connect your tools</div><div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>Code host, ticket source, and optional chat notifications.</div></div>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 5 }}>WHERE YOUR TICKETS COME FROM</div>
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
{([["notion", "Notion", "notion", false], ["jira", "Jira", "jira", false], ["linear", "Linear", "linear", false], ["gh-issues", "GitHub Issues", "github", false]] as [string, string, SourceId, boolean][]).map(([id, name, iconId]) => {
const st = connState[id] || (id === "notion" ? "connected" : "off");
return (
<div key={id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "6px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><SourceIcon id={iconId} size={14} />{name}</span>
{st === "connected" ? <StatusPill tone="success">Connected</StatusPill> : st === "connecting" ? <StatusPill tone="warning">Connecting…</StatusPill> : <AppButton onClick={() => { setConnState((p) => ({ ...p, [id]: "connecting" })); setTimeout(() => setConnState((p) => ({ ...p, [id]: "connected" })), 600); }}>Connect</AppButton>}
</div>
);
})}
</div>
</div>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 5 }}>WHERE YOUR CODE LIVES</div>
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
{([["github", "GitHub", "github", false], ["gitlab", "GitLab", "gitlab", true], ["bitbucket", "Bitbucket", null, true]] as [string, string, SourceId | null, boolean][]).map(([id, name, iconId, soon]) => {
const st = connState[id] || (id === "github" ? "connected" : "off");
return (
<div key={id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "6px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, opacity: soon ? 0.55 : 1 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>{iconId ? <SourceIcon id={iconId} size={14} /> : <span style={{ width: 14, textAlign: "center" }}>⎇</span>}{name}</span>
{soon ? <StatusPill tone="neutral">Coming soon</StatusPill> : st === "connected" ? <StatusPill tone="success">Connected</StatusPill> : <AppButton onClick={() => setConnState((p) => ({ ...p, [id]: "connected" }))}>Connect</AppButton>}
</div>
);
})}
</div>
</div>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 5 }}>CHAT &amp; NOTIFICATIONS (OPTIONAL)</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "6px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><span>#</span>Slack <span style={{ fontSize: 10.5, color: t.text.tertiary }}>· @quibo alerts &amp; approvals</span></span>
<StatusPill tone="neutral">Coming soon</StatusPill>
</div>
</div>
</div>
) : null}
{obStep === 4 ? (() => {
const GH_CATALOG = [
  { full: "Learning-Heroes/herolabs-frontend", org: "Learning-Heroes", name: "herolabs-frontend", lang: "TypeScript" },
  { full: "Learning-Heroes/herolabs-backend", org: "Learning-Heroes", name: "herolabs-backend", lang: "Node / TS" },
  { full: "Learning-Heroes/lh-universe", org: "Learning-Heroes", name: "lh-universe", lang: "Monorepo" },
  { full: "omarjesusperezortiz/quibo", org: "omarjesusperezortiz", name: "quibo", lang: "Electron / TS" },
  { full: "omarjesusperezortiz/quibo-ops", org: "omarjesusperezortiz", name: "quibo-ops", lang: "Shell / CI" },
];
const vis = GH_CATALOG.filter((r) => (obGhOrg === "All" || r.org === obGhOrg) && r.full.toLowerCase().includes(obSearch.toLowerCase()));
return (
<div data-ob-step="repos" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
<div><div style={{ fontSize: 16, fontWeight: 600 }}>Import repos as apps</div><div style={{ fontSize: 11.5, color: t.text.secondary, marginTop: 2 }}>Synced from GitHub. Select the repositories Quibo should treat as apps.</div></div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
<span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 999, border: "1px solid " + t.border.strong, background: t.fill.secondary, color: t.text.primary, display: "inline-flex", alignItems: "center", gap: 5 }}><SourceIcon id="github" size={12} />GitHub · synced</span>
<span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary, opacity: 0.55, display: "inline-flex", alignItems: "center", gap: 5 }}><SourceIcon id="gitlab" size={12} />GitLab · Coming soon</span>
<span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: t.text.tertiary, opacity: 0.55 }}>Bitbucket · Coming soon</span>
</div>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<select value={obGhOrg} onChange={(e: ChangeEvent<HTMLSelectElement>) => setObGhOrg(e.target.value)} style={{ padding: "6px 8px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 11.5 }}>
<option value="All">All GitHub orgs</option>
<option value="Learning-Heroes">Learning-Heroes</option>
<option value="omarjesusperezortiz">omarjesusperezortiz</option>
</select>
<input value={obSearch} onChange={(e: ChangeEvent<HTMLInputElement>) => setObSearch(e.target.value)} placeholder="Search GitHub repos…" style={{ flex: 1, padding: "6px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12 }} />
</div>
<div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 185, overflowY: "auto" }}>
{vis.map((rp) => { const on = obRepos.includes(rp.name); return (
<label key={rp.full} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "6px 10px", borderRadius: 7, fontSize: 12, cursor: "pointer", border: "1px solid " + (on ? t.border.strong : t.border.subtle), background: on ? t.fill.secondary : t.bg.base }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><input type="checkbox" checked={on} onChange={() => setObRepos(on ? obRepos.filter((x) => x !== rp.name) : [...obRepos, rp.name])} /><span><span style={{ color: t.text.tertiary }}>{rp.org}/</span><strong>{rp.name}</strong></span></span>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{rp.lang}</span>
</label>); })}
</div>
<div style={{ fontSize: 11.5, color: obRepos.length ? t.text.success : t.text.tertiary }}>{obRepos.length} repo{obRepos.length === 1 ? "" : "s"} selected as apps</div>
</div>
);
})() : null}
{obStep === 5 ? (<><div style={{ fontSize: 18, fontWeight: 700 }}>You're set</div><div style={{ fontSize: 12.5, color: t.text.secondary }}>{obRepos.length} project{obRepos.length === 1 ? "" : "s"} connected: {obRepos.join(", ")}. Drop a ticket in your Notion board or GitHub issues and the first agent will pick it up. Approvals arrive in Needs you.</div></>) : null}
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
<button type="button" onClick={() => setObStep(null)} style={{ background: "transparent", border: "none", color: t.text.tertiary, fontSize: 11.5, cursor: "pointer" }}>Skip setup</button>
<div style={{ display: "flex", gap: 6 }}>
{obStep > 0 ? <AppButton onClick={() => setObStep(obStep - 1)}>Back</AppButton> : null}
<span style={{ opacity: obStep === 4 && obRepos.length === 0 ? 0.4 : 1, pointerEvents: obStep === 4 && obRepos.length === 0 ? "none" : "auto" }} aria-disabled={obStep === 4 && obRepos.length === 0}><AppButton primary onClick={() => { if (obStep === 1 && !obClaude) { showToast("Connect Claude first"); return; } if (obStep === 4 && obRepos.length === 0) return; if (obStep >= 5) { setPickedProjects(obRepos); setObStep(null); setView("home"); showToast("Welcome to Quibo"); } else setObStep(obStep + 1); }}>{obStep === 0 ? "Get started" : obStep === 5 ? "Open Home" : "Continue"}</AppButton></span>
</div>
</div>
</div>
</div>
) : null}
<style>{[
  "[data-quibo-proto] button:focus-visible, [data-quibo-proto] input:focus-visible, [data-quibo-proto] select:focus-visible, [data-quibo-proto] [data-list-row='1']:focus-visible { outline: 2px solid " + t.text.accent + "; outline-offset: 1px; }",
  "[data-quibo-proto] [data-list-row='1']:hover { background: " + t.fill.secondary + " !important; }",
  "[data-quibo-proto] button { transition: background 120ms ease, border-color 120ms ease, color 120ms ease; }",
].join("\n")}</style>
{/* TOP BAR */}
<div
data-topbar="1"
style={{
position: "relative",
height: 40,
padding: "0 12px",
borderBottom: "1px solid " + t.border.default,
background: t.bg.subtle,
display: "flex",
alignItems: "center",
justifyContent: "space-between",
gap: 10,
flexWrap: "wrap",
}}
>
<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
<span style={{ fontWeight: 700, fontSize: 13, letterSpacing: "-0.01em" }}>Quibo</span>
{!mv3 ? (
<>
<button type="button" onClick={() => { if (view === "machines") { const next = machineScope === "mini" ? "all" : "mini"; setMachineScope(next); showToast("Machine scope: " + (next === "all" ? "All Machines" : "Mac mini")); } else { pushBack(view === "factory" ? "Pipeline" : view); setMachineScope("all"); setView("machines"); } }} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 9px", borderRadius: 7, border: "1px solid " + (view === "machines" ? t.border.strong : t.border.default), background: view === "machines" ? t.fill.secondary : t.bg.base, color: t.text.primary, fontSize: 11.5, cursor: "pointer" }}>
<span style={{ width: 7, height: 7, borderRadius: 4, background: t.text.success }} />
<span>{machineScope === "all" ? "All Machines · 2 computers" : "Mac mini · Local"}</span>
<span style={{ color: t.text.tertiary }}>▾</span>
</button>
<button type="button" onClick={() => { const next = machineScope === "mini" ? "all" : "mini"; setMachineScope(next); showToast("Scope: " + (next === "all" ? "All Machines (Mac mini + MacBook)" : "Mac mini only")); }} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "2px 7px", fontSize: 10.5, color: t.text.secondary, cursor: "pointer" }}>
{machineScope === "all" ? "Show Mac mini only" : "Switch to All Machines"}
</button>
</>
) : machinesMode === "c" ? (() => {
const mList = ORG_MACHINES[orgId];
const onlineCnt = mList.filter((m) => m.online).length;
return (
<button type="button" data-header-machines="1" onClick={() => setHeaderMachPop(!headerMachPop)} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 9px", borderRadius: 999, border: "1px solid " + (headerMachPop ? t.border.strong : t.border.default), background: headerMachPop ? t.fill.secondary : t.bg.base, color: t.text.primary, fontSize: 11, cursor: "pointer" }}>
<span style={{ width: 7, height: 7, borderRadius: 4, background: t.text.success }} />
<span>{onlineCnt}/{mList.length} machines online</span>
<span style={{ color: t.text.tertiary }}>▾</span>
</button>
);
})() : null}
</div>
{mv3 && machinesMode === "c" && headerMachPop ? (
<div data-popover="header-machines" style={{ position: "absolute", top: 44, left: 68, zIndex: 44, width: 320, borderRadius: 10, border: "1px solid " + t.border.default, background: t.bg.subtle, boxShadow: "0 12px 32px rgba(0,0,0,0.55)", padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5, fontWeight: 600 }}>
<span>{org.name} · Machines</span>
<button type="button" onClick={() => { setHeaderMachPop(false); openOrgSettings("machines"); }} style={{ background: "transparent", border: "none", color: t.text.accent, fontSize: 11, cursor: "pointer" }}>Manage →</button>
</div>
{ORG_MACHINES[orgId].map((m) => (
<div key={m.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 11.5 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><span style={{ width: 7, height: 7, borderRadius: 4, background: m.online ? t.text.success : t.text.tertiary, opacity: m.online ? 1 : 0.45 }} /><span><strong>{m.name}</strong><div style={{ fontSize: 10, color: t.text.tertiary }}>{m.role} · {m.lastSeen}</div></span></span>
<StatusPill tone={m.online ? "success" : "neutral"}>{m.online ? "Online" : "Offline"}</StatusPill>
</div>
))}
</div>
) : null}

<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
<button type="button" onClick={() => { setCmdQuery(""); setCmdOpen(true); }} style={{ display: "inline-flex", alignItems: "center", gap: 16, padding: "3px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, fontSize: 11, color: t.text.tertiary, cursor: "pointer" }}>
<span>Jump to...</span>
<span style={{ fontSize: 10, padding: "0 4px", borderRadius: 4, background: t.fill.secondary, color: t.text.secondary }}>⌘K</span>
</button>
{!mv3 ? (
<button type="button" onClick={() => { pushBack(view === "factory" ? pipelineLabel : view); setView("machines"); }} style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", fontSize: 11, color: t.text.secondary, fontVariantNumeric: "tabular-nums" }}>
CPU {org.cpuPct}% · {org.ramFreePct}% RAM free
</button>
) : resMode === "b" && org.ramFreePct < 30 ? (
<button type="button" data-pressure-pill="1" onClick={() => openOrgSettings("machines")} style={{ display: "inline-flex", alignItems: "center", gap: 5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.text.warning, background: "rgba(212,163,0,0.1)", color: t.text.warning, fontSize: 10.5, cursor: "pointer" }}>
⚠ Mac mini · {org.ramFreePct}% RAM free
</button>
) : null}
{mv3 && needsYouMode === "a" ? (() => {
const stuckRows = orgPipeline.filter((r) => r.statusGroup === "Stuck");
const failedCiRows = orgPipeline.filter((r) => r.ci === "Failed" && r.statusGroup !== "Stuck");
const totalAlerts = pendingGates.length + stuckRows.length + failedCiRows.length;
return (
<button
  type="button"
  data-notif-bell="1"
  title="Notifications — approvals, stuck agents & failed CI"
  onClick={() => setBellOpen((o) => !o)}
  style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5, padding: "3px 8px", borderRadius: 6, border: "1px solid " + (bellOpen ? t.border.strong : t.border.subtle), background: bellOpen ? t.fill.secondary : "transparent", color: t.text.primary, fontSize: 11, cursor: "pointer" }}
>
<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
{totalAlerts > 0 ? <span style={{ fontSize: 10, fontWeight: 600, padding: "0 5px", borderRadius: 999, background: t.fill.dangerSubtle, color: t.text.danger, fontVariantNumeric: "tabular-nums" }}>{totalAlerts}</span> : null}
</button>
);
})() : null}
</div>
</div>
{mv3 && needsYouMode === "a" && bellOpen ? (() => {
const stuckRows = orgPipeline.filter((r) => r.statusGroup === "Stuck");
const failedCiRows = orgPipeline.filter((r) => r.ci === "Failed" && r.statusGroup !== "Stuck");
return (
<div data-popover="notif-bell" style={{ position: "absolute", top: 42, right: 12, zIndex: 48, width: 350, maxWidth: "92%", borderRadius: 9, border: "1px solid " + t.border.default, background: t.bg.subtle, boxShadow: "0 14px 36px rgba(0,0,0,0.58)", padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 6, borderBottom: "1px solid " + t.border.subtle }}>
<span style={{ fontSize: 12, fontWeight: 600 }}>Needs your attention</span>
<button type="button" onClick={() => setBellOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 12 }}>✕</button>
</div>
{pendingGates.length > 0 ? (
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em" }}>APPROVALS ({pendingGates.length})</div>
{pendingGates.map((g) => (
<button key={g.id} type="button" onClick={() => { setBellOpen(false); openTicketDetail(g.ticket, "Notifications"); }} style={{ textAlign: "left", padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, cursor: "pointer", display: "flex", flexDirection: "column", gap: 2 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}><strong style={{ color: t.text.warning }}>{g.kind}</strong><span style={{ color: t.text.tertiary }}>{g.ticket}</span></div>
<div style={{ fontSize: 11.5 }}>{g.title}</div>
</button>
))}
</div>
) : null}
{stuckRows.length > 0 ? (
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
<div style={{ fontSize: 10, color: t.text.danger, letterSpacing: "0.06em" }}>STUCK AGENTS ({stuckRows.length})</div>
{stuckRows.map((r) => (
<button key={r.id} type="button" onClick={() => { setBellOpen(false); setView("factory"); setFactoryTab("pipeline"); setSuperviseId(null); setSelectedPipelineId(r.id); }} style={{ textAlign: "left", padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, borderLeft: "2px solid " + t.text.danger, background: t.bg.base, color: t.text.primary, cursor: "pointer", display: "flex", flexDirection: "column", gap: 2 }}>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 11 }}><strong>{r.id} · {r.agent}</strong><span style={{ color: t.text.danger }}>Stuck</span></div>
<div style={{ fontSize: 11, color: t.text.secondary }}>{r.stuckReason || r.title}</div>
</button>
))}
</div>
) : null}
{failedCiRows.length > 0 ? (
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
<div style={{ fontSize: 10, color: t.text.danger, letterSpacing: "0.06em" }}>FAILED CI ({failedCiRows.length})</div>
{failedCiRows.map((r) => (
<button key={r.id} type="button" onClick={() => { setBellOpen(false); setView("factory"); setFactoryTab("pipeline"); setSuperviseId(null); setSelectedPipelineId(r.id); }} style={{ textAlign: "left", padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, borderLeft: "2px solid " + t.text.danger, background: t.bg.base, color: t.text.primary, cursor: "pointer", fontSize: 11.5 }}>
<strong>{r.id}</strong> · PR {r.pr} CI failed
</button>
))}
</div>
) : null}
</div>
);
})() : null}

{newTicketOpen ? (
<div data-modal="new-ticket" onClick={(e) => { if (e.target === e.currentTarget) setNewTicketOpen(false); }} style={{ position: "absolute", inset: 0, zIndex: 46, background: "rgba(0,0,0,0.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
<div style={{ width: 460, maxWidth: "94%", borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, padding: 18, boxShadow: "0 18px 48px rgba(0,0,0,0.6)", display: "flex", flexDirection: "column", gap: 11 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 15.5, fontWeight: 600 }}>New ticket</span>
<button type="button" onClick={() => setNewTicketOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 14 }}>✕</button>
</div>
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, marginBottom: 4 }}>SOURCE</div>
<div style={{ display: "flex", gap: 6 }}>
{(["internal", "notion"] as const).map((s) => (
<button key={s} type="button" onClick={() => setNtSource(s)} style={{ flex: 1, padding: "6px 10px", borderRadius: 7, fontSize: 12, cursor: "pointer", border: "1px solid " + (ntSource === s ? t.border.strong : t.border.subtle), background: ntSource === s ? t.fill.secondary : "transparent", color: t.text.primary }}>{s === "internal" ? "Internal (no Notion sync)" : "Notion (sprint factory)"}</button>
))}
</div>
</div>
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, marginBottom: 4 }}>TITLE</div>
<input value={ntTitle} onChange={(e: ChangeEvent<HTMLInputElement>) => setNtTitle(e.target.value)} placeholder="e.g. Audit JWT refresh token rotation" style={{ width: "100%", padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12.5, boxSizing: "border-box" }} />
</div>
<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, marginBottom: 4 }}>ASSIGN TO</div>
<select value={ntAssign} onChange={(e: ChangeEvent<HTMLSelectElement>) => setNtAssign(e.target.value)} style={{ width: "100%", padding: "7px 9px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12 }}>
{["Architect", "Security", "Lead"].map((n) => <option key={n} value={n}>{n}</option>)}
</select>
</div>
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, marginBottom: 4 }}>APP / REPO</div>
<select value={ntApp} onChange={(e: ChangeEvent<HTMLSelectElement>) => setNtApp(e.target.value)} style={{ width: "100%", padding: "7px 9px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 12 }}>
{MV_APPS.map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
</select>
</div>
</div>
<div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 4 }}>
<AppButton onClick={() => setNewTicketOpen(false)}>Cancel</AppButton>
<span style={{ opacity: ntTitle.trim() ? 1 : 0.45, pointerEvents: ntTitle.trim() ? "auto" : "none" }}>
<AppButton primary onClick={() => {
const nextId = ntSource === "internal" ? "QB-I-" + (15 + unifiedTickets.length) : "ET-" + (3610 + unifiedTickets.length);
const created: UnifiedTicket = { id: nextId, title: ntTitle.trim(), source: ntSource, stage: 0, apps: [ntApp], owner: ntAssign, agents: [{ name: ntAssign, role: "Owner", state: "running", line: "Started on internal task" }], prs: [], summary: ntSource === "internal" ? "Internal ticket assigned directly to " + ntAssign + " (no Notion sync)." : "Synced with Notion sprint board." };
setUnifiedTickets((prev) => [created, ...prev]);
setUSelectedId(nextId);
setNewTicketOpen(false);
setNtTitle("");
setView("tasks");
showToast("Created " + nextId + " (" + ntSource + ") → " + ntAssign);
}}>Create ticket</AppButton>
</span>
</div>
</div>
</div>
) : null}
{newAgentOpen ? <NewAgentModal projects={org.repos.map((r) => r.name)} onClose={() => setNewAgentOpen(false)} onCreate={(a) => { setQAgents((l) => [...l.filter((x) => x.id !== a.id), a]); setAgentId(a.id); setAgentChats((p) => ({ ...p, [a.id]: [{ me: false, text: "Hi, I'm " + a.name + ". " + (a.role ? "I'll focus on: " + a.role : "Tell me what to watch.") }] })); setNewAgentOpen(false); setView("agentchat"); }} /> : null}
{mv3 && settingsModalOpen ? (
<div data-modal="settings" onClick={(e) => { if (e.target === e.currentTarget) setSettingsModalOpen(false); }} style={{ position: "absolute", inset: 0, zIndex: 42, background: "rgba(0,0,0,0.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
<div style={{ width: 880, maxWidth: "96%", height: 590, maxHeight: "90%", borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.base, boxShadow: "0 18px 48px rgba(0,0,0,0.6)", display: "flex", flexDirection: "column", overflow: "hidden" }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", borderBottom: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 14, fontWeight: 600 }}>Settings</span>
<span style={{ fontSize: 11, color: t.text.tertiary }}>· {settingsScope === "org" ? org.name + " (Org)" : "Orca & Personal"}</span>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Esc to close</span>
<button type="button" aria-label="Close settings" onClick={() => setSettingsModalOpen(false)} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, color: t.text.secondary, cursor: "pointer", fontSize: 12, padding: "2px 7px" }}>✕</button>
</div>
</div>
<div style={{ flex: 1, minHeight: 0, display: "flex" }}>
<div data-settings-nav="modal" style={{ width: 215, flex: "none", borderRight: "1px solid " + t.border.default, background: t.bg.subtle, padding: "10px 8px", overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
<div>
<div style={{ fontSize: 9.5, color: t.text.tertiary, letterSpacing: "0.07em", padding: "0 8px 5px", fontWeight: 600 }}>ORGANIZATION · {org.short}</div>
{ORG_NAV_V3[0].items.map(([id, label]) => (
<button key={id} type="button" onClick={() => { setSettingsScope("org"); setSettingsTab(id); }} style={{ width: "100%", textAlign: "left", padding: "5px 8px", borderRadius: 6, border: "none", background: settingsTab === id ? t.fill.secondary : "transparent", color: settingsTab === id ? t.text.primary : t.text.secondary, fontSize: 12, fontWeight: settingsTab === id ? 600 : 400, cursor: "pointer", marginBottom: 1 }}>{label}</button>
))}
</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
{ORCA_SETTINGS_NAV.map((g) => (
<div key={g.group}>
<div style={{ fontSize: 9.5, color: t.text.tertiary, letterSpacing: "0.07em", padding: "0 8px 4px", fontWeight: 600 }}>{g.group}</div>
{g.items.map(([id, label]) => (
<button key={id} type="button" onClick={() => { setSettingsScope("you"); setSettingsTab(id); }} style={{ width: "100%", textAlign: "left", padding: "5px 8px", borderRadius: 6, border: "none", background: settingsTab === id ? t.fill.secondary : "transparent", color: settingsTab === id ? t.text.primary : t.text.secondary, fontSize: 12, fontWeight: settingsTab === id ? 600 : 400, cursor: "pointer", marginBottom: 1 }}>{label}</button>
))}
</div>
))}
</div>
</div>
<div style={{ flex: 1, minWidth: 0, padding: 16, overflowY: "auto", display: "flex", flexDirection: "column", gap: 12 }}>
{renderSettingsPane()}
</div>
</div>
</div>
</div>
) : null}
{mv3 && orgMenu ? (
<div data-menu="org" style={{ position: "absolute", top: 78, left: 54, zIndex: 35, width: 250, borderRadius: 10, border: "1px solid " + t.border.default, background: t.bg.subtle, boxShadow: "0 8px 24px rgba(0,0,0,0.45)", padding: 6 }}>
<div style={{ display: "flex", gap: 8, alignItems: "center", padding: 8, borderBottom: "1px solid " + t.border.subtle, marginBottom: 4 }}><span style={{ width: 30, height: 30, borderRadius: 8, border: "1px solid " + t.border.strong, display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 12 }}>{org.short}</span><div><div style={{ fontSize: 13, fontWeight: 600 }}>{org.name}</div><div style={{ fontSize: 10.5, color: t.text.tertiary }}>Owner · {org.db}</div></div></div>
{([["Org settings", () => openOrgSettings("org")], ["Members & roles", () => openOrgSettings("rbac")], ["Integrations", () => { setConnHL(""); openOrgSettings("integrations"); }], ["Workflows", () => openOrgSettings("workflows")], ["Budgets", () => openOrgSettings("budgets")], ["Invite people", () => { setOrgMenu(false); showToast("Invite link copied (sample)"); }]] as [string, () => void][]).map(([l, go]) => <button key={l} type="button" onClick={go} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px", borderRadius: 6, border: "none", background: "transparent", color: t.text.primary, fontSize: 12.5, cursor: "pointer" }}>{l}</button>)}
<div style={{ borderTop: "1px solid " + t.border.subtle, marginTop: 4, paddingTop: 4 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, padding: "4px 10px" }}>SWITCH ORG</div>
{(Object.keys(ORGS) as OrgId[]).map((id) => <button key={id} type="button" onClick={() => { switchOrg(id); setOrgMenu(false); }} style={{ display: "block", width: "100%", textAlign: "left", padding: "5px 10px", borderRadius: 6, border: "none", background: id === orgId ? t.fill.secondary : "transparent", color: t.text.primary, fontSize: 12, cursor: "pointer" }}>{id === orgId ? "✓ " : ""}{ORGS[id].name}</button>)}
</div>
</div>
) : null}
{mv3 && meMenu ? (
<div data-menu="me" style={{ position: "absolute", bottom: 40, left: 50, zIndex: 35, width: 278, borderRadius: 10, border: "1px solid " + t.border.default, background: t.bg.subtle, boxShadow: "0 8px 24px rgba(0,0,0,0.45)", padding: 6 }}>
<div style={{ display: "flex", gap: 9, alignItems: "flex-start", padding: 8, borderBottom: "1px solid " + t.border.subtle, marginBottom: 4 }}>
<span style={{ width: 32, height: 32, borderRadius: 16, flex: "none", border: "1px solid " + t.border.strong, display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>O</span>
<div style={{ minWidth: 0 }}>
<div style={{ fontSize: 13, fontWeight: 600 }}>Omar Perez Ortiz</div>
<div style={{ fontSize: 10.5, color: t.text.secondary, marginTop: 2 }}>Signed in to <strong>{org.name}</strong> as</div>
<div style={{ fontSize: 11, color: t.text.success, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>● {linkedEmails[orgId]}</div>
</div>
</div>
<div style={{ fontSize: 10, color: t.text.tertiary, padding: "2px 10px 4px" }}>ORG SESSION · {org.short}</div>
{([["Profile", () => openYourSettings("account")], ["AI Provider Accounts", () => openYourSettings("profiles")], ["Remote hosts", () => openYourSettings("machines")]] as [string, () => void][]).map(([l, go]) => <button key={l} type="button" onClick={go} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px", borderRadius: 6, border: "none", background: "transparent", color: t.text.primary, fontSize: 12.5, cursor: "pointer" }}>{l}</button>)}
<div style={{ borderTop: "1px solid " + t.border.subtle, marginTop: 4, paddingTop: 4 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, padding: "2px 10px 4px" }}>THIS COMPUTER (NO LOGIN)</div>
<button type="button" onClick={() => openYourSettings("appearance")} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px", borderRadius: 6, border: "none", background: "transparent", color: t.text.primary, fontSize: 12.5, cursor: "pointer" }}>Preferences</button>
</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, marginTop: 4, paddingTop: 4, display: "flex", flexDirection: "column", gap: 1 }}>
<button type="button" onClick={() => { setMeMenu(false); setOrgSignInStep("email"); setOrgSignInEmail(""); setOrgSignInOpen(true); }} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px", borderRadius: 6, border: "none", background: "transparent", color: t.text.accent, fontSize: 12, cursor: "pointer" }}>+ Sign in to another org…</button>
<button type="button" onClick={() => { setMeMenu(false); showToast("Signed out of " + org.name + " (" + linkedEmails[orgId] + ") (sample)"); }} style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px", borderRadius: 6, border: "none", background: "transparent", color: t.text.secondary, fontSize: 12, cursor: "pointer" }}>Sign out of this org</button>
</div>
</div>
) : null}
{orgSignInOpen ? (
<div data-modal="org-signin" onClick={(e) => { if (e.target === e.currentTarget) setOrgSignInOpen(false); }} style={{ position: "absolute", inset: 0, zIndex: 46, background: "rgba(0,0,0,0.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
<div style={{ width: 460, maxWidth: "94%", borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, padding: 20, boxShadow: "0 18px 48px rgba(0,0,0,0.6)", display: "flex", flexDirection: "column", gap: 12 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
<div>
<div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.border.default, color: t.text.secondary, marginBottom: 6 }}>D3 · Option A (Recommended) · Slack-style per-org session</div>
<div style={{ fontSize: 16, fontWeight: 600 }}>Sign in to another organization</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 3 }}>Each org in the rail keeps its own email, AI provider account and integrations. App preferences stay local on this computer.</div>
</div>
<button type="button" aria-label="Close" onClick={() => setOrgSignInOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 14 }}>✕</button>
</div>
{orgSignInStep === "email" ? (
<>
<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
<label style={{ fontSize: 11.5, color: t.text.secondary, fontWeight: 500 }}>Work or personal email</label>
<input value={orgSignInEmail} onChange={(e: ChangeEvent<HTMLInputElement>) => setOrgSignInEmail(e.target.value)} placeholder="you@company.com" style={{ width: "100%", padding: "8px 10px", borderRadius: 7, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 13, boxSizing: "border-box" }} />
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
{["you@learningheroes.com", "omarjesus.perezortiz@gmail.com"].map((em) => (
<button key={em} type="button" onClick={() => setOrgSignInEmail(em)} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.border.subtle, background: "transparent", color: t.text.tertiary, cursor: "pointer" }}>{em}</button>
))}
</div>
</div>
<div style={{ display: "flex", gap: 8 }}>
<span style={{ flex: 1, opacity: orgSignInEmail.trim() ? 1 : 0.45, pointerEvents: orgSignInEmail.trim() ? "auto" : "none" }}>
<AppButton primary onClick={() => setOrgSignInStep("sent")}>Send magic link</AppButton>
</span>
<AppButton onClick={() => { if (!orgSignInEmail.trim()) setOrgSignInEmail("you@company.com"); setOrgSignInStep("sent"); }}>Continue with SSO / Google</AppButton>
</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 10 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 6 }}>ALREADY SIGNED IN ON THIS COMPUTER</div>
{(Object.keys(ORGS) as OrgId[]).map((id) => (
<div key={id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5, padding: "5px 8px", borderRadius: 6, background: t.bg.base, border: "1px solid " + t.border.subtle, marginBottom: 4 }}>
<span><strong>{ORGS[id].name}</strong> <span style={{ color: t.text.tertiary }}>· {linkedEmails[id]}</span></span>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{ORGS[id].profile}</span>
</div>
))}
</div>
</>
) : (
<div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "8px 0" }}>
<div style={{ padding: 12, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.base, fontSize: 12.5, lineHeight: 1.5 }}>
<div style={{ fontWeight: 600, marginBottom: 4 }}>Waiting for sign-in…</div>
<div style={{ color: t.text.secondary }}>We sent a magic link to <strong>{orgSignInEmail || "you@company.com"}</strong>. Finish sign-in in your browser to add the organization to the left rail.</div>
</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<AppButton onClick={() => setOrgSignInStep("email")}>← Back</AppButton>
<AppButton primary onClick={() => { setOrgSignInOpen(false); showToast("Signed in to new org as " + (orgSignInEmail || "you@company.com") + " (sample)"); }}>Done (sample)</AppButton>
</div>
</div>
)}
</div>
</div>
) : null}
{accountBOpen ? (
<div data-modal="account-b" onClick={(e) => { if (e.target === e.currentTarget) setAccountBOpen(false); }} style={{ position: "absolute", inset: 0, zIndex: 46, background: "rgba(0,0,0,0.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
<div style={{ width: 540, maxWidth: "95%", borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, padding: 20, boxShadow: "0 18px 48px rgba(0,0,0,0.6)", display: "flex", flexDirection: "column", gap: 12 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
<div>
<div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 10.5, padding: "2px 8px", borderRadius: 999, border: "1px solid " + t.border.default, color: t.text.secondary, marginBottom: 6 }}>D3 · Option B (GitHub-style) · One Quibo account</div>
<div style={{ fontSize: 16, fontWeight: 600 }}>Quibo Account</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>Single sign-in to Quibo. Link a separate work email and AI provider account per organization.</div>
</div>
<button type="button" aria-label="Close" onClick={() => setAccountBOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 14 }}>✕</button>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 10, padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.base }}>
<span style={{ width: 36, height: 36, borderRadius: 18, border: "1px solid " + t.border.strong, display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>O</span>
<div style={{ flex: 1 }}>
<div style={{ fontSize: 13.5, fontWeight: 600 }}>Omar Perez Ortiz</div>
<div style={{ fontSize: 11.5, color: t.text.secondary }}>Primary Quibo login · omarjesus.perezortiz@gmail.com</div>
</div>
<StatusPill tone="success">1 login</StatusPill>
</div>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 6 }}>LINKED ORG IDENTITIES</div>
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{(Object.keys(ORGS) as OrgId[]).map((id) => (
<div key={id} style={{ padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.base, display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 13, fontWeight: 600 }}>{ORGS[id].name} <span style={{ fontSize: 11, color: t.text.tertiary, fontWeight: 400 }}>({ORGS[id].short})</span></span>
<StatusPill tone="neutral">{id === "lh" ? "Company" : "Personal"}</StatusPill>
</div>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
<span style={{ color: t.text.tertiary }}>Your identity here</span>
<span>{linkedEmails[id]}</span>
</div>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
<span style={{ color: t.text.tertiary }}>AI Provider Account</span>
<span>{id === "lh" ? "Claude · LH Enterprise (lh-prod)" : "Claude · Personal Max (personal)"}</span>
</div>
<div style={{ display: "flex", gap: 6, marginTop: 2 }}>
<AppButton onClick={() => showToast("Link different email for " + ORGS[id].name + " (sample)")}>Link different email</AppButton>
<AppButton onClick={() => showToast("Switch AI provider for " + ORGS[id].name + " (sample)")}>Switch Claude account</AppButton>
</div>
</div>
))}
</div>
</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid " + t.border.subtle, paddingTop: 10 }}>
<AppButton onClick={() => showToast("Signed out of Quibo (all orgs) (sample)")}>Sign out of Quibo</AppButton>
<AppButton primary onClick={() => setAccountBOpen(false)}>Close</AppButton>
</div>
</div>
</div>
) : null}
{mv3 && prefsOpen ? (
<div data-modal="prefs" style={{ position: "absolute", inset: 0, zIndex: 40, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center" }}>
<div style={{ width: 620, maxWidth: "94%", height: 400, borderRadius: 12, border: "1px solid " + t.border.default, background: t.bg.subtle, display: "flex", overflow: "hidden" }}>
<div style={{ width: 170, borderRight: "1px solid " + t.border.default, padding: 12, display: "flex", flexDirection: "column", gap: 2 }}>
<div style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Preferences</div>
{["Appearance", "Notifications", "Keyboard", "Language & region"].map((p) => <button key={p} type="button" onClick={() => setPrefsTab(p)} style={{ textAlign: "left", padding: "6px 8px", borderRadius: 6, border: "none", background: prefsTab === p ? t.fill.secondary : "transparent", color: prefsTab === p ? t.text.primary : t.text.secondary, fontSize: 12.5, cursor: "pointer" }}>{p}</button>)}
</div>
<div style={{ flex: 1, padding: 16, display: "flex", flexDirection: "column", gap: 10, overflowY: "auto" }}>
<div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ fontSize: 14, fontWeight: 600 }}>{prefsTab}</span><button type="button" onClick={() => setPrefsOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 13 }}>✕</button></div>
<div style={{ fontSize: 11, color: t.text.tertiary }}>Your settings · only affects you, in every org.</div>
{prefsTab === "Appearance" ? (
<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
<div style={{ display: "flex", gap: 6 }}>{(["System", "Dark", "Light"] as const).map((m) => <button key={m} type="button" onClick={() => setAppearance(m)} style={{ padding: "6px 14px", borderRadius: 7, fontSize: 12, cursor: "pointer", border: "1px solid " + (appearance === m ? t.border.strong : t.border.subtle), background: appearance === m ? t.fill.secondary : "transparent", color: t.text.primary }}>{m}</button>)}</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 10 }}>
<div style={{ fontSize: 11, fontWeight: 600, color: t.text.secondary, marginBottom: 6 }}>Status bar</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
<span>Show resource usage (CPU / RAM)</span>
<button type="button" onClick={() => { setStatusBarResOn((v) => !v); setResPopOpen(false); }} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 5, border: "1px solid " + t.border.default, background: statusBarResOn ? t.fill.successSubtle : "transparent", color: statusBarResOn ? t.text.success : t.text.tertiary, cursor: "pointer" }}>{statusBarResOn ? "On" : "Off"}</button>
</div>
</div>
</div>
) : null}
{prefsTab === "Notifications" ? Object.keys(notif).map((k) => <div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, padding: "5px 0", borderBottom: "1px solid " + t.border.subtle }}><span>{k}</span><button type="button" onClick={() => setNotif((p) => ({ ...p, [k]: !p[k] }))} style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 5, border: "1px solid " + t.border.default, background: notif[k] ? t.fill.successSubtle : "transparent", color: notif[k] ? t.text.success : t.text.tertiary, cursor: "pointer" }}>{notif[k] ? "On" : "Off"}</button></div>) : null}
{prefsTab === "Keyboard" ? [["⌘K", "Jump to anything"], ["⌘1–9", "Switch org"], ["G then P", "Go to Pipeline"], ["/", "Search tickets"]].map(([k, d]) => <div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, padding: "4px 0" }}><span style={{ fontFamily: "ui-monospace, monospace", padding: "1px 6px", border: "1px solid " + t.border.default, borderRadius: 4 }}>{k}</span><span style={{ color: t.text.secondary }}>{d}</span></div>) : null}
{prefsTab === "Language & region" ? <div style={{ fontSize: 12, color: t.text.secondary }}>Language: English · Timezone: Europe/Madrid</div> : null}
</div>
</div>
</div>
) : null}
{/* TOAST BANNER */}
{toast ? (
<div
style={{
padding: "6px 14px",
background: t.fill.accentSubtle,
borderBottom: "1px solid " + t.border.default,
display: "flex",
alignItems: "center",
justifyContent: "space-between",
fontSize: 11.5,
color: t.text.primary,
}}
>
<span>● {toast}</span>
<button
type="button"
onClick={() => setToast("")}
style={{ background: "transparent", border: "none", color: t.text.secondary, cursor: "pointer", fontSize: 11 }}
>
Dismiss ✕
</button>
</div>
) : null}

{/* BODY: ORG RAIL + SIDEBAR (OR SETTINGS NAV) + MAIN */}
<div style={{ display: "flex", flex: 1, minHeight: 620 }}>
{/* FAR-LEFT ORG RAIL (ALWAYS VISIBLE, EVEN IN SETTINGS) */}
<div
style={{
width: 46,
flex: "none",
borderRight: "1px solid " + t.border.default,
background: t.bg.base,
display: "flex",
flexDirection: "column",
alignItems: "center",
justifyContent: "space-between",
padding: "10px 0",
}}
>
<div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
{(["qb", "lh"] as OrgId[]).map((id) => {
const active = orgId === id;
const count = gates.filter((g) => g.org === id && g.state === "pending").length;
return (
<button
key={id}
type="button"
onClick={() => switchOrg(id)}
title={ORGS[id].name + " · " + ORG_MACHINES[id].filter((m) => m.online).length + "/" + ORG_MACHINES[id].length + " machines online"}
style={{
position: "relative",
width: 30,
height: 30,
borderRadius: 8,
border: "1px solid " + (active ? t.text.primary : t.border.default),
background: active ? t.fill.secondary : "transparent",
color: active ? t.text.primary : t.text.secondary,
fontSize: 11,
fontWeight: 700,
cursor: "pointer",
}}
>
{ORGS[id].short}
{count > 0 ? (
<span
style={{
position: "absolute",
top: -3,
right: -3,
width: 12,
height: 12,
borderRadius: 6,
background: t.text.warning,
color: t.bg.base,
fontSize: 8.5,
fontWeight: 700,
display: "inline-flex",
alignItems: "center",
justifyContent: "center",
}}
>
{count}
</span>
) : null}
</button>
);
})}
<button
type="button"
data-rail="add-org"
onClick={() => {
setOrgSignInStep("email");
setOrgSignInEmail("");
setOrgSignInOpen(true);
}}
title="Sign in to another org"
style={{
width: 30,
height: 30,
borderRadius: 8,
border: "1px dashed " + t.border.default,
background: "transparent",
color: t.text.tertiary,
fontSize: 14,
cursor: "pointer",
}}
>
+
</button>
</div>

{mv3 ? (
<button type="button" title="You" data-me="avatar" onClick={() => { setMeMenu(!meMenu); setOrgMenu(false); }} style={{ width: 30, height: 30, borderRadius: 15, border: "1px solid " + (meMenu ? t.text.primary : t.border.strong), background: t.fill.secondary, color: t.text.primary, fontSize: 12, fontWeight: 700, cursor: "pointer", position: "relative" }}>O<span style={{ position: "absolute", right: -1, bottom: -1, width: 8, height: 8, borderRadius: 4, background: t.text.success, border: "1px solid " + t.bg.base }} /></button>
) : (
<button
type="button"
onClick={() => {
if (view === "settings") {
setView("home");
} else {
pushBack(view === "factory" ? "Pipeline" : view);
setView("settings");
}
}}
title="Settings"
style={{
width: 30,
height: 30,
borderRadius: 8,
border: "1px solid " + (view === "settings" ? t.text.primary : t.border.subtle),
background: view === "settings" ? t.fill.secondary : "transparent",
color: view === "settings" ? t.text.primary : t.text.secondary,
fontSize: 14,
cursor: "pointer",
}}
>
⚙
</button>
)}
</div>

{/* APP SIDEBAR OR SETTINGS SIDEBAR */}
{view === "settings" ? (
<div data-settings-nav="page" style={{ width: 214, flex: "none", borderRight: "1px solid " + t.border.default, background: t.bg.subtle, padding: 10, display: "flex", flexDirection: "column", justifyContent: "space-between", overflowY: "auto" }}>
<div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
<button type="button" onClick={() => (backEntry ? goBack() : setView("home"))} style={{ textAlign: "left", background: "transparent", border: "none", color: t.text.secondary, fontSize: 12, padding: "4px 6px", cursor: "pointer" }}>← Back to app</button>
{SETTINGS_NAV.map((g) => (
<div key={g.group}>
<div style={{ fontSize: 9.5, color: t.text.tertiary, letterSpacing: "0.07em", padding: "0 8px 4px", fontWeight: 600 }}>{g.group === "ORGANIZATION" ? "ORGANIZATION · " + org.short : g.group}</div>
{g.items.map(([id, label]) => (
<button key={id} type="button" onClick={() => setSettingsTab(id)} style={{ width: "100%", textAlign: "left", padding: "5px 8px", borderRadius: 6, border: "none", background: settingsTab === id ? t.fill.secondary : "transparent", color: settingsTab === id ? t.text.primary : t.text.secondary, fontSize: 12, fontWeight: settingsTab === id ? 600 : 400, cursor: "pointer", marginBottom: 1 }}>{label}</button>
))}
</div>
))}
</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, padding: "8px 6px 0", borderTop: "1px solid " + t.border.subtle }}>Quibo v0.9 · Orca v2.14</div>
</div>
) : (
<div style={{ width: sideCollapsed ? 52 : 210, flex: "none", borderRight: "1px solid " + t.border.default, background: t.bg.subtle, padding: sideCollapsed ? "10px 6px" : 10, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 10, transition: "width 0.15s" }}>
<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 4 }}>
{sideCollapsed ? null : mv3 ? (
<div style={{ padding: "0 2px", display: "flex", flexDirection: "column", gap: 5 }}>
<button type="button" data-org-header="1" onClick={() => { setOrgMenu(!orgMenu); setMeMenu(false); }} style={{ textAlign: "left", background: orgMenu ? t.fill.secondary : "transparent", border: "none", borderRadius: 6, padding: "3px 6px", color: t.text.primary, fontSize: 14, fontWeight: 700, cursor: "pointer" }}>{org.name} ▾</button>
<div style={{ display: "flex", gap: 4, flexWrap: "wrap", padding: "0 4px" }}>
{(() => {
const notionSt = connState["notion"] || "error";
const srcChipLabel = orgId === "lh" ? (notionSt === "error" ? "Notion · needs attention" : "Notion connected") : "GitHub connected";
const srcChipWarn = orgId === "lh" && notionSt === "error";
const mList = ORG_MACHINES[orgId];
const mOnline = mList.filter((m) => m.online).length;
const chips: [string, () => void, boolean][] = [
  [srcChipLabel, () => { setConnHL(orgId === "lh" ? "notion" : "github"); openOrgSettings("integrations"); }, srcChipWarn],
  ...(machinesMode === "a" ? [[mOnline + "/" + mList.length + " machines online", () => openOrgSettings("machines"), false] as [string, () => void, boolean]] : []),
  [(orgId === "lh" ? 2 : org.repos.length) + " apps", () => { setView("apps"); }, false],
];
return chips.map(([l, go, warn]) => <button key={l} type="button" data-chip={l} onClick={go} style={{ fontSize: 10, padding: "1px 7px", borderRadius: 999, border: "1px solid " + (warn ? t.text.danger : t.border.default), background: warn ? "rgba(239,68,68,0.08)" : "transparent", color: warn ? t.text.danger : t.text.secondary, cursor: "pointer" }}>{l}</button>);
})()}
</div>
</div>
) : <div style={{ padding: "2px 6px" }}><div style={{ fontSize: 13, fontWeight: 600 }}>{org.name}</div><div style={{ fontSize: 10.5, color: t.text.tertiary, marginTop: 2 }}>{org.subtitle}</div></div>}
<button type="button" title={sideCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setSideCollapsed(!sideCollapsed)} style={{ border: "1px solid " + t.border.subtle, background: "transparent", color: t.text.secondary, borderRadius: 5, fontSize: 11, padding: "1px 6px", cursor: "pointer", margin: sideCollapsed ? "0 auto" : 0 }}>{sideCollapsed ? "»" : "«"}</button>
</div>
{mv2 ? (
<div data-sidebar="agents" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
{sideCollapsed ? null : <div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", padding: "0 8px 2px" }}>AGENTS</div>}
{qAgents.filter((a) => !a.archived).map((a) => (
<button key={a.id} type="button" title={a.name} onClick={() => { setAgentId(a.id); setBackEntry(null); setView("agentchat"); }} style={{ display: "flex", alignItems: "center", gap: 7, justifyContent: sideCollapsed ? "center" : "flex-start", padding: "4px 8px", borderRadius: 6, border: "none", background: view === "agentchat" && agentId === a.id ? t.fill.secondary : "transparent", color: t.text.primary, cursor: "pointer", fontSize: 12, textAlign: "left" }}>
<AgentAvatar name={a.name} size={18} />{sideCollapsed ? null : <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.name}</span>}{!sideCollapsed && a.pinned ? <span style={{ fontSize: 9.5, color: t.text.tertiary }}>📌</span> : null}
</button>
))}
{sideCollapsed ? null : <button type="button" onClick={() => setNewAgentOpen(true)} style={{ textAlign: "left", padding: "4px 8px", border: "1px dashed " + t.border.default, borderRadius: 6, background: "transparent", color: t.text.secondary, fontSize: 11.5, cursor: "pointer", marginTop: 2 }}>+ New agent</button>}
</div>
) : null}
<div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
{navItems.filter((item) => {
if (!mv3) return true;
if (item.id === "needs" && needsYouMode !== "c") return false;
return ["home", "needs", "tasks", "factory", "agents", "apps"].includes(item.id) || (moreOpen && ["automations", "accounts"].includes(item.id));
}).map((item) => {
const active = view === item.id;
return (
<button key={item.id} type="button" title={item.label} onClick={() => { setBackEntry(null); if (item.id === "settings") setSettingsTab("integrations"); setView(item.id); }} style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: sideCollapsed ? "center" : "space-between", gap: 6, padding: mv3 ? "5px 8px" : "6px 8px", borderRadius: 6, border: "none", background: active ? t.fill.secondary : "transparent", color: active ? t.text.primary : t.text.secondary, fontSize: 12, fontWeight: active ? 500 : 400, cursor: "pointer", textAlign: "left" }}>
<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sideCollapsed ? item.icon : item.icon + "  " + (mv3 && item.id === "tasks" ? "Tasks" : mv2 && item.id === "tasks" ? "Tickets" : mv3 && item.id === "factory" ? pipelineLabel : mv3 && item.id === "agents" ? "Agents" : mv3 && item.id === "accounts" ? "Quotas" : mv2 && item.id === "agents" ? "Agents view" : item.label)}</span>
{sideCollapsed ? null : item.soon ? <span style={{ fontSize: 9.5, color: t.text.warning }}>Próx.</span> : item.count !== undefined ? (mv3 ? <span style={{ fontSize: 10.5, fontVariantNumeric: "tabular-nums", color: item.green ? t.text.success : item.id === "needs" ? t.text.danger : t.text.tertiary }}>{item.green ? "● " + item.count : item.count}</span> : <span style={{ fontSize: 10.5, padding: "0 6px", borderRadius: 999, background: item.green ? t.fill.successSubtle : t.fill.secondary, color: item.green ? t.text.success : t.text.secondary }}>{item.green ? "● " + item.count : item.count}</span>) : null}
</button>
);
})}
{mv3 && !sideCollapsed ? <button type="button" onClick={() => setMoreOpen(!moreOpen)} style={{ textAlign: "left", padding: "5px 8px", border: "none", background: "transparent", color: t.text.tertiary, fontSize: 11.5, cursor: "pointer" }}>{moreOpen ? "▾ Less" : "▸ More"}</button> : null}
</div>
{sideCollapsed ? null : (
<>
{mv2 ? (
<div data-sidebar="apps">
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", padding: "0 8px 4px" }}>APPS</div>
{(orgId === "lh" ? MV_APPS.map((x) => x.id) : org.repos.map((x) => x.name)).map((n) => (
<button key={n} type="button" onClick={() => { pushBack(view === "factory" ? "Pipeline" : view); setProjectName(n); setView("project"); }} style={{ width: "100%", display: "block", padding: "3px 8px", fontSize: 11.5, color: t.text.secondary, background: view === "project" && projectName === n ? t.fill.secondary : "transparent", border: "none", borderRadius: 5, cursor: "pointer", textAlign: "left" }}>{n}</button>
))}
</div>
) : null}
{(mv2 ? [] : [
["projects", "PROJECTS", (pickedProjects ? pickedProjects.map((n) => ({ name: n, live: org.repos.find((x) => x.name === n)?.live ?? 0 })) : org.repos).map((rp) => ({ k: rp.name, label: rp.name, right: rp.live + " live", go: () => { pushBack(view === "factory" ? "Pipeline" : view); setProjectName(rp.name); setView("project"); } }))],
["links", "LINKS", ORG_LINKS[orgId].map((lk) => ({ k: lk[0], label: lk[0] + " ↗", right: "", href: lk[1] }))],
["bots", "BOTS", BOTS[orgId].map((b) => ({ k: b.id, label: b.short, right: b.soon ? "Próx." : "●", go: () => { pushBack(view === "factory" ? "Pipeline" : view); setView("bots"); } }))],
] as [string, string, { k: string; label: string; right: string; href?: string; go?: () => void }[]][]).map(([key, label, rows]) => (
<div key={key}>
<button type="button" onClick={() => setFolded((p) => ({ ...p, [key]: !p[key] }))} style={{ width: "100%", display: "flex", justifyContent: "space-between", fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", padding: "0 8px 4px", background: "transparent", border: "none", cursor: "pointer" }}><span>{folded[key] ? "▸" : "▾"} {label}</span><span>{rows.length}</span></button>
{folded[key] ? null : rows.map((row) => row.href ? (
<a key={row.k} href={row.href} target="_blank" rel="noreferrer" style={{ display: "block", padding: "3px 8px", fontSize: 11.5, color: t.text.secondary, textDecoration: "none", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{row.label}</a>
) : (
<button key={row.k} type="button" onClick={row.go} style={{ width: "100%", display: "flex", justifyContent: "space-between", padding: "3px 8px", fontSize: 11.5, color: t.text.secondary, background: (key === "projects" && view === "project" && projectName === row.k) || (key === "bots" && view === "bots") ? t.fill.secondary : "transparent", border: "none", borderRadius: 5, cursor: "pointer" }}><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.label}</span><span style={{ fontSize: 10, color: row.right === "Próx." ? t.text.warning : t.text.success }}>{row.right}</span></button>
))}
</div>
))}
{mv3 ? null : (
<button type="button" onClick={() => { pushBack(view === "factory" ? "Pipeline" : view); setView("accounts"); }} style={{ textAlign: "left", padding: 8, borderRadius: 8, border: "1px solid " + t.border.subtle, background: t.bg.base, cursor: "pointer", color: t.text.primary }}>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: t.text.tertiary }}><span>CLAUDE QUOTA</span><span style={{ color: t.text.warning }}>Próx.</span></div>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginTop: 4 }}><span style={{ color: t.text.secondary }}>Weekly</span><span>{org.quotaWeekly}%</span></div>
<div style={{ height: 5, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}><div style={{ width: org.quotaWeekly + "%", height: "100%", background: t.text.success }} /></div>
</button>
)}
</>
)}
</div>
{sideCollapsed || mv3 ? null : <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5, color: t.text.tertiary, paddingTop: 8, borderTop: "1px solid " + t.border.subtle }}><span>Workers: {org.workersUsed} / {org.workersMax}</span><span>Synced 1s</span></div>}
</div>
)}

{/* MAIN CONTENT + REAL APP-LEVEL RIGHT DRAWER (D11-A) */}
<div ref={contentAreaRef} data-content-area="1" data-quibo-proto="1" style={{ flex: 1, minWidth: 0, position: "relative", display: "flex", overflow: "hidden" }}>
<div style={{ flex: 1, minWidth: 0, padding: 16, position: "relative", display: "flex", flexDirection: "column", gap: 12, overflowX: "auto", overflowY: "auto" }}>
{screenState !== "normal" && view !== "settings" ? (
<div style={{ position: "absolute", inset: 0, zIndex: 5, background: t.bg.base, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
<div style={{ maxWidth: 380, textAlign: "center", display: "flex", flexDirection: "column", gap: 10, alignItems: "center" }}>
{screenState === "loading" ? (
<>
{[0, 1, 2].map((i) => <div key={i} style={{ width: 320 - i * 60, height: 12, borderRadius: 6, background: t.fill.secondary, opacity: pulse ? 1 : 0.5 }} />)}
<div style={{ fontSize: 12, color: t.text.tertiary }}>Loading {view} from quibo-engine…</div>
</>
) : screenState === "empty" ? (
<>
<div style={{ fontSize: 15, fontWeight: 600 }}>{EMPTY_COPY[view]?.[0] || "Nothing here yet"}</div>
<div style={{ fontSize: 12, color: t.text.secondary }}>{EMPTY_COPY[view]?.[1] || "Connect a project to get started."}</div>
<AppButton primary onClick={() => setScreenState("normal")}>{EMPTY_COPY[view]?.[2] || "Get started"}</AppButton>
</>
) : (
<>
<div style={{ fontSize: 15, fontWeight: 600, color: t.text.danger }}>Can't reach quibo-engine</div>
<div style={{ fontSize: 12, color: t.text.secondary }}>Mac mini (100.110.82.11:7742) did not answer. Your agents keep running; this view will refresh when it reconnects.</div>
<div style={{ display: "flex", gap: 6 }}><AppButton primary onClick={() => { setScreenState("loading"); setTimeout(() => setScreenState("normal"), 900); }}>Retry</AppButton><AppButton onClick={() => { setSettingsTab("machines"); setView("settings"); setScreenState("normal"); }}>Machine settings</AppButton></div>
</>
)}
</div>
</div>
) : null}
{/* BREADCRUMB / BACK BAR */}
{backEntry && view !== "settings" ? (
<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5 }}>
<button
type="button"
onClick={goBack}
style={{
background: t.bg.subtle,
border: "1px solid " + t.border.default,
borderRadius: 6,
padding: "2px 8px",
color: t.text.primary,
cursor: "pointer",
fontSize: 11,
}}
>
← Back to {backEntry.label}
</button>
<span style={{ color: t.text.tertiary }}>/ {view}</span>
</div>
) : null}

{/* HOME — CONTROL ROOM */}
{view === "home" ? (
<>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
<div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
<span style={{ fontSize: 16, fontWeight: 600 }}>Control room</span>
<span style={{ fontSize: 13, color: t.text.secondary }}>{org.name}</span>
<StatusPill tone="neutral">Sample data</StatusPill>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: t.text.secondary }}>
<span>
<span style={{ color: t.text.success }}>●</span> Mac mini (100.110.82.11) · Engine synced
</span>
<AppButton onClick={() => { pushBack("Home"); setView("machines"); }}>All Machines</AppButton>
</div>
</div>

{/* TOP ROW */}
<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(260px, 1fr))", gap: 12 }}>
<DeckCard
title="Needs you"
badge={<StatusPill tone={pendingGates.length > 0 ? "danger" : "success"}>{pendingGates.length}</StatusPill>}
actionLabel={mv3 && needsYouMode === "a" ? "Open bell →" : "Open queue →"}
onAction={() => { if (mv3 && needsYouMode === "a") { setBellOpen(true); } else { pushBack("Home"); setFocusedGateId(null); setView("needs"); } }}
>
{pendingGates.length === 0 ? (
<div style={{ padding: "24px 12px", textAlign: "center", fontSize: 12, color: t.text.tertiary }}>
All clear — nothing is waiting for your approval right now.
</div>
) : (
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{pendingGates.slice(0, 3).map((g) => (
<div
key={g.id}
onClick={() => openGate(g.id, "Home")}
style={{
padding: "9px 10px",
borderRadius: 8,
border: "1px solid " + t.border.subtle,
background: t.bg.base,
cursor: "pointer",
display: "flex",
flexDirection: "column",
gap: 4,
}}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
<StatusPill tone={g.kind === "Merge gate" ? "success" : "warning"}>{g.kind}</StatusPill>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>{g.ticket}</span>
</div>
<div style={{ fontSize: 12, fontWeight: 500, color: t.text.primary }}>{g.title}</div>
<div style={{ fontSize: 11, color: t.text.tertiary }}>{g.meta}</div>
</div>
))}
</div>
)}
</DeckCard>

<DeckCard
title="Agents running"
badge={<StatusPill tone="success">● {orgSessions.length} active</StatusPill>}
actionLabel="All sessions →"
onAction={() => { pushBack("Home"); setView("agents"); }}
>
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{orgSessions.map((s) => (
<div
key={s.id}
style={{
padding: "9px 10px",
borderRadius: 8,
border: "1px solid " + t.border.subtle,
background: t.bg.base,
display: "flex",
alignItems: "center",
justifyContent: "space-between",
gap: 8,
}}
>
<div style={{ minWidth: 0 }}>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span style={{ fontSize: 12, fontWeight: 600, color: t.text.primary }}>{s.name}</span>
<StatusPill tone={s.runtime === "cloud" ? "accent" : "neutral"}>
{s.runtime === "cloud" ? "Cloud · Próx." : "Local · " + s.host}
</StatusPill>
</div>
<div style={{ fontSize: 11, color: t.text.tertiary, marginTop: 2 }}>
{s.repo} · {s.ticket} · {s.branch}
</div>
</div>
<AppButton onClick={() => openSession(s.id, "Home")}>
{s.runtime === "cloud" ? "Open cloud" : "Open terminal"}
</AppButton>
</div>
))}
</div>
</DeckCard>
</div>

{/* BOTTOM ROW */}
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(220px, 1fr))", gap: 12 }}>
<DeckCard
title="Sprint tasks"
badge={<StatusPill>{org.sprint.total} total</StatusPill>}
actionLabel="Open board →"
onAction={() => { pushBack("Home"); setTaskFilter("All"); setTaskMode("board"); setView("tasks"); }}
>
<div style={{ height: 7, borderRadius: 4, background: t.fill.secondary, overflow: "hidden", display: "flex" }}>
<div style={{ width: donePct + "%", background: t.text.success }} />
<div style={{ width: progPct + "%", background: t.text.warning }} />
<div style={{ width: revPct + "%", background: t.text.accent }} />
</div>
<div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
{(
[
["In progress", "In progress", org.sprint.inProgress, t.text.warning],
["Needs review", "Review", org.sprint.review, t.text.accent],
["Not started", "Not started", org.sprint.notStarted, t.text.tertiary],
["Done", "Done", org.sprint.done, t.text.success],
] as [string, string, number, string][]
).map(([label, filterVal, val, col]) => (
<button
key={label}
type="button"
onClick={() => {
pushBack("Home");
setTaskFilter(filterVal);
setTaskMode("list");
setView("tasks");
}}
style={{
display: "flex",
justifyContent: "space-between",
padding: "3px 4px",
borderRadius: 5,
background: "transparent",
border: "none",
cursor: "pointer",
color: t.text.primary,
fontSize: 11.5,
}}
>
<span style={{ color: t.text.secondary }}>
<span style={{ color: col, marginRight: 6 }}>●</span>
{label}
</span>
<span style={{ fontVariantNumeric: "tabular-nums" }}>{val} →</span>
</button>
))}
</div>
<div style={{ marginTop: "auto", paddingTop: 8, borderTop: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", fontSize: 10.5, color: t.text.tertiary }}>
<span>Source: Notion</span>
<span>{org.sprint.total - org.sprint.done} open</span>
</div>
</DeckCard>

<DeckCard
title="Recent automations"
actionLabel="Configure →"
onAction={() => { pushBack("Home"); setView("automations"); }}
>
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{orgAutos.slice(0, 3).map((a) => (
<div
key={a.id}
onClick={() => {
pushBack("Home");
setSelectedAutoId(a.id);
setView("automations");
}}
style={{
padding: "7px 9px",
borderRadius: 7,
border: "1px solid " + t.border.subtle,
background: t.bg.base,
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 6,
cursor: "pointer",
}}
>
<div style={{ minWidth: 0 }}>
<div style={{ fontSize: 11.5, fontWeight: 500, color: t.text.primary }}>{a.name}</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>{a.lastRun}</div>
</div>
<StatusPill tone={a.active ? "success" : "neutral"}>{a.active ? "PASS" : "Paused"}</StatusPill>
</div>
))}
</div>
</DeckCard>

<DeckCard
title="Machine health · Mac mini"
actionLabel="All Machines →"
onAction={() => { pushBack("Home"); setView("machines"); }}
>
<div
onClick={() => { pushBack("Home"); setView("machines"); }}
style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11, cursor: "pointer" }}
>
<div>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>CPU</span>
<span style={{ fontVariantNumeric: "tabular-nums" }}>{org.cpuPct}% · load {org.loadAvg}</span>
</div>
<div style={{ height: 5, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}>
<div style={{ width: org.cpuPct + "%", height: "100%", background: org.cpuPct > 75 ? t.text.warning : t.text.success }} />
</div>
</div>
<div>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>Memory</span>
<span style={{ fontVariantNumeric: "tabular-nums" }}>{org.ramUsed} · {org.ramFreePct}% free</span>
</div>
<div style={{ height: 5, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}>
<div style={{ width: (100 - org.ramFreePct) + "%", height: "100%", background: t.text.secondary }} />
</div>
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
{[
["DISK", org.diskFree],
["SWAP", org.swapUsed],
["UPTIME", org.uptime],
].map(([k, v]) => (
<div key={k} style={{ padding: "5px 6px", borderRadius: 6, background: t.bg.base, border: "1px solid " + t.border.subtle }}>
<div style={{ fontSize: 9.5, color: t.text.tertiary }}>{k}</div>
<div style={{ fontSize: 10.5, color: t.text.primary, marginTop: 2 }}>{v}</div>
</div>
))}
</div>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 10.5, color: t.text.tertiary, paddingTop: 4, borderTop: "1px solid " + t.border.subtle }}>
<span>Workers: {org.workersUsed} / {org.workersMax} slots</span>
<span style={{ color: t.text.success }}>Engine online</span>
</div>
</div>
</DeckCard>
</div>
</>
) : null}

{/* NEEDS YOU */}
{view === "needs" ? (
<>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<span style={{ fontSize: 16, fontWeight: 600 }}>Needs you</span>
<StatusPill tone={pendingGates.length > 0 ? "warning" : "success"}>{pendingGates.length} pending</StatusPill>
<SoonBadge label="Slack mirror & RBAC firmado · Próximamente" />
</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>
Approvals, spec reviews, and agent questions for {org.name}
</div>
</div>
<div style={{ display: "flex", gap: 6 }}>
<AppButton primary={gatesFilter === "pending"} onClick={() => setGatesFilter("pending")}>Pending ({pendingGates.length})</AppButton>
<AppButton primary={gatesFilter === "all"} onClick={() => setGatesFilter("all")}>All ({orgGates.length})</AppButton>
<AppButton onClick={() => { setGates(INITIAL_GATES); setFocusedGateId(null); showToast("Demo gates reset"); }}>Reset</AppButton>
</div>
</div>

{visibleGates.length === 0 ? (
<div style={{ padding: 36, textAlign: "center", border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, color: t.text.secondary, fontSize: 12.5 }}>
All caught up — 0 pending gates for {org.name}.
</div>
) : (
<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
{visibleGates.map((g) => {
const focused = focusedGateId === g.id;
return (
<div
key={g.id}
style={{
padding: 14,
borderRadius: 10,
border: "1px solid " + (focused ? t.text.accent : t.border.default),
background: t.bg.subtle,
display: "flex",
justifyContent: "space-between",
alignItems: "flex-start",
gap: 12,
flexWrap: "wrap",
}}
>
<div style={{ flex: 1, minWidth: 260, display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<StatusPill tone={g.kind === "Merge gate" ? "success" : g.kind === "Spec review" ? "accent" : "warning"}>
{g.kind}
</StatusPill>
<button
type="button"
onClick={() => openTicketDetail(g.ticket, "Needs you")}
style={{ background: "transparent", border: "none", padding: 0, color: t.text.accent, fontSize: 11.5, cursor: "pointer", textDecoration: "underline" }}
>
{g.ticket} ↗
</button>
{g.state !== "pending" ? (
<StatusPill tone={g.state === "changes" ? "danger" : "success"}>
{g.state === "approved" ? "Approved" : g.state === "answered" ? "Answered: " + g.answer : "Changes requested"}
</StatusPill>
) : null}
</div>
<div style={{ fontSize: 13.5, fontWeight: 600 }}>{g.title}</div>
<div style={{ fontSize: 12, color: t.text.secondary }}>{g.detail}</div>
<div style={{ fontSize: 11, color: t.text.tertiary }}>{g.meta}</div>
</div>

<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
{g.state === "pending" ? (
g.options && g.options.length > 0 ? (
g.options.map((opt, idx) => (
<AppButton key={opt} primary={idx === 0} onClick={() => resolveGate(g.id, "answered", opt)}>
{opt}
</AppButton>
))
) : (
<>
{FACTORY_PIPELINE.some((r) => r.id === g.ticket) ? (
<AppButton onClick={() => { openTicketDetail(g.ticket, "Needs you"); setDrawerTab("changes"); }}>View changes · Próx.</AppButton>
) : null}
<AppButton primary onClick={() => resolveGate(g.id, "approved")}>Approve</AppButton>
<AppButton onClick={() => resolveGate(g.id, "changes")}>Request changes</AppButton>
</>
)
) : (
<AppButton onClick={() => openTicketDetail(g.ticket, "Needs you")}>Inspect ticket</AppButton>
)}
</div>
</div>
);
})}
</div>
)}
</>
) : null}

{/* TASKS */}
{view === "tasks" ? (
<>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.04em", color: t.text.secondary, marginRight: 4 }}>TASKS</span>
{["All", "Not started", "In progress", "Review", "To test", "Done"].map((st) => (
<button
key={st}
type="button"
onClick={() => setTaskFilter(st)}
style={{
padding: "3px 8px",
borderRadius: 6,
border: "1px solid " + (taskFilter === st ? t.border.strong : t.border.subtle),
background: taskFilter === st ? t.fill.secondary : "transparent",
color: taskFilter === st ? t.text.primary : t.text.secondary,
fontSize: 11,
cursor: "pointer",
}}
>
{st}
</button>
))}
</div>
<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
<input
type="text"
value={taskSearch}
onChange={(e: ChangeEvent<HTMLInputElement>) => setTaskSearch(e.target.value)}
placeholder="Search titles (/)"
style={{
padding: "4px 8px",
borderRadius: 6,
border: "1px solid " + t.border.default,
background: t.bg.subtle,
color: t.text.primary,
fontSize: 11.5,
width: 150,
}}
/>
<button type="button" onClick={() => setShowInternalInTasks(!showInternalInTasks)} style={{ padding: "4px 9px", borderRadius: 6, fontSize: 11, cursor: "pointer", border: "1px solid " + (showInternalInTasks ? t.border.strong : t.border.subtle), background: showInternalInTasks ? t.fill.secondary : "transparent", color: showInternalInTasks ? t.text.primary : t.text.tertiary }}>{showInternalInTasks ? "✓ Internal (" + unifiedTickets.filter((x) => x.source === "internal").length + ")" : "+ Show Internal"}</button>
<AppButton onClick={() => setTaskMode(taskMode === "list" ? "board" : "list")}>
{taskMode === "list" ? "Board view" : "List view"}
</AppButton>
<AppButton primary onClick={() => { setNtSource("internal"); setNtAssign("Architect"); setNtTitle(""); setNewTicketOpen(true); }}>+ New ticket</AppButton>
</div>
</div>
<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", padding: "6px 8px", borderRadius: 8, border: "1px solid " + t.border.subtle, background: t.bg.subtle }}>
<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
<span style={{ fontSize: 10.5, color: t.text.tertiary, marginRight: 4 }}>Source</span>
{SOURCE_ORDER.map((sid) => { const ok = ORG_SOURCES[orgId].includes(sid); const act = curSrc === sid; return (
<button key={sid} type="button" title={ok ? SOURCE_LABEL[sid] : SOURCE_LABEL[sid] + " · not connected"} aria-label={SOURCE_LABEL[sid]} aria-pressed={act} data-task-source={sid} onClick={() => { if (ok) setTaskSrc((p) => ({ ...p, [orgId]: sid })); else showToast(SOURCE_LABEL[sid] + " is not connected · Settings › Connectors"); }} style={{ width: 24, height: 24, display: "inline-flex", alignItems: "center", justifyContent: "center", borderRadius: 4, border: "none", background: act ? t.fill.secondary : "transparent", color: act ? t.text.primary : t.text.tertiary, opacity: ok ? 1 : 0.55, cursor: ok ? "pointer" : "not-allowed" }}><SourceIcon id={sid} /></button>); })}
<span style={{ fontSize: 11, color: t.text.secondary, marginLeft: 6 }}>{SOURCE_LABEL[curSrc]}{curSrc === "github" ? " Issues" : ""} · {org.name}</span>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11 }}>
{(syncState[orgId + curSrc] || "idle") === "syncing" ? <span style={{ color: t.text.secondary, display: "inline-flex", alignItems: "center", gap: 5 }}><span style={{ display: "inline-block", width: 10, height: 10, borderRadius: 5, border: "2px solid " + t.border.default, borderTopColor: t.text.primary, transform: pulse ? "rotate(0deg)" : "rotate(180deg)", transition: "transform 0.5s linear" }} />Syncing with {SOURCE_LABEL[curSrc]}…</span>
: syncState[orgId + curSrc] === "error" ? <span style={{ color: t.text.danger }}>Sync failed: {SOURCE_LABEL[curSrc]} token expired · <button type="button" onClick={() => { setSettingsTab("integrations"); pushBack("Tasks"); setView("settings"); }} style={{ background: "transparent", border: "none", color: t.text.danger, textDecoration: "underline", cursor: "pointer", fontSize: 11, padding: 0 }}>Reconnect</button></span>
: <span style={{ color: t.text.tertiary }}>Last synced {syncedAt[orgId + curSrc] || "2 min ago"}</span>}
<AppButton onClick={() => { const k = orgId + curSrc; setSyncState((p) => ({ ...p, [k]: "syncing" })); setTimeout(() => { setSyncState((p) => ({ ...p, [k]: "idle" })); setSyncedAt((p) => ({ ...p, [k]: "just now" })); showToast("Synced " + orgTasks.filter((x) => srcOfTask(x) === curSrc).length + " tasks from " + SOURCE_LABEL[curSrc]); }, 1400); }}>{syncState[orgId + curSrc] === "error" ? "Retry sync" : "Sync with " + SOURCE_LABEL[curSrc]}</AppButton>
<button type="button" onClick={() => setSyncState((p) => ({ ...p, [orgId + curSrc]: "error" }))} style={{ background: "transparent", border: "none", color: t.text.tertiary, fontSize: 10.5, cursor: "pointer" }}>Simulate error</button>
</div>
</div>
{filteredTasks.length === 0 && taskFilter === "All" && !taskSearch ? <div style={{ fontSize: 12, color: t.text.tertiary, padding: 16, textAlign: "center", border: "1px dashed " + t.border.subtle, borderRadius: 8 }}>No tasks from {SOURCE_LABEL[curSrc]} yet. Sync, or create an issue in {SOURCE_LABEL[curSrc]}.</div> : null}

{mv3 && needsYouMode === "b" ? (
<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
<button type="button" data-tasks-needs-me="1" onClick={() => setTasksNeedsMeOnly((v) => !v)} style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, cursor: "pointer", border: "1px solid " + (tasksNeedsMeOnly ? t.text.danger : t.border.subtle), background: tasksNeedsMeOnly ? t.fill.dangerSubtle : "transparent", color: tasksNeedsMeOnly ? t.text.danger : t.text.secondary }}>
● Needs me ({needsMeIds.size})
</button>
{tasksNeedsMeOnly ? <span style={{ fontSize: 11, color: t.text.tertiary }}>Showing tickets waiting on your approval, stuck agents, or failed CI</span> : null}
</div>
) : null}
{taskMode === "list" ? (
<div style={{ position: "relative", display: "grid", gridTemplateColumns: mv3 && ticketOpenMode !== "c" ? "1fr" : "minmax(300px, 1.35fr) minmax(260px, 1fr)", gap: 12, flex: 1 }}>
{!(mv3 && ticketOpenMode === "b" && activeTask) ? (
<div data-list-container="1" role="table" style={{ border: "1px solid " + t.border.subtle, borderRadius: 8, background: t.bg.subtle, overflow: "hidden" }}>
<div
style={{
display: "grid",
gridTemplateColumns: "1fr 78px 115px 62px 44px",
padding: "8px 10px",
borderBottom: "1px solid " + t.border.default,
fontSize: 10.5,
color: t.text.tertiary,
}}
>
<span>Title</span>
<span>Stage</span>
<span>Agents</span>
<span>Priority</span>
<span style={{ textAlign: "right" }}>Edited</span>
</div>
{showInternalInTasks ? (() => {
const internalList = unifiedTickets.filter((u) => u.source === "internal");
if (!internalList.length) return null;
return (
<div data-internal-group="1">
<button
  type="button"
  data-internal-toggle="1"
  aria-expanded={internalGroupOpen}
  onClick={() => setInternalGroupOpen((o) => !o)}
  style={{
    width: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "6px 10px",
    border: "none",
    borderBottom: "1px solid " + t.border.subtle,
    background: t.bg.base,
    color: t.text.secondary,
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
    textAlign: "left",
  }}
>
  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
    <span style={{ width: 10, display: "inline-block", color: t.text.tertiary }}>{internalGroupOpen ? "▾" : "▸"}</span>
    <span>Internal</span>
    <span style={{ fontSize: 10, fontWeight: 500, fontVariantNumeric: "tabular-nums", color: t.text.tertiary }}>{internalList.length}</span>
  </span>
  <span style={{ fontSize: 10.5, fontWeight: 400, color: t.text.tertiary }}>Standing agent tasks · no Notion sync</span>
</button>
{internalGroupOpen ? internalList.map((u) => {
const isSelInt = selectedInternalId === u.id;
const openInt = () => { setSelectedInternalId(u.id); setSelectedTaskId(""); setUSelectedId(u.id); };
return (
<div
key={u.id}
role="row"
tabIndex={0}
data-list-row="1"
data-internal-task={u.id}
onClick={openInt}
onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => handleListRowKeyDown(e, openInt)}
style={{
display: "grid",
gridTemplateColumns: "1fr 78px 115px 62px 44px",
alignItems: "center",
gap: 6,
padding: "7px 10px",
borderBottom: "1px solid " + t.border.subtle,
borderLeft: isSelInt ? "2px solid " + t.text.accent : "2px solid transparent",
background: isSelInt ? t.fill.secondary : "transparent",
cursor: "pointer",
fontSize: 11.5,
}}
>
<div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
<span style={{ fontSize: 9.5, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.strong, color: t.text.accent, flex: "none" }}>Internal</span>
<span style={{ fontWeight: 600, flex: "none" }}>{u.id}</span>
<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.title}</span>
{u.delegatedBy ? <span style={{ fontSize: 9.5, color: t.text.warning, flex: "none" }}>← {u.delegatedBy}</span> : null}
</div>
<div><StatusPill tone="accent">{MV_FLOW[u.stage]}</StatusPill></div>
<div style={{ display: "flex", gap: 3, overflow: "hidden" }}>{u.agents.slice(0, 2).map((a) => <span key={a.name} style={{ fontSize: 10, padding: "1px 5px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: a.state === "running" ? t.text.success : t.text.tertiary, whiteSpace: "nowrap" }}>{a.state === "running" ? "● " : ""}{a.name}</span>)}</div>
<div><StatusPill tone="neutral">Internal</StatusPill></div>
<span style={{ fontSize: 11, color: t.text.tertiary, textAlign: "right" }}>now</span>
</div>
);
}) : null}
</div>
);
})() : null}
{filteredTasks.map((tk) => {
const sel = activeTask?.id === tk.id && !selectedInternalId;
const needsAttn = needsMeIds.has(tk.id);
const uMatch = unifiedTickets.find((u) => u.id === tk.id);
const stageLbl = uMatch ? MV_FLOW[uMatch.stage] : tk.status === "Done" ? "Deploy" : tk.status === "Review" ? "Review" : tk.status === "To test" ? "Test" : tk.status === "In progress" ? "Dev" : "Spec";
const openTk = () => { setSelectedInternalId(""); setSelectedTaskId(tk.id); };
return (
<div
key={tk.id}
role="row"
tabIndex={0}
data-list-row="1"
data-task-row={tk.id}
onClick={openTk}
onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => handleListRowKeyDown(e, openTk)}
style={{
display: "grid",
gridTemplateColumns: "1fr 78px 115px 62px 44px",
alignItems: "center",
gap: 6,
padding: "7px 10px",
borderBottom: "1px solid " + t.border.subtle,
borderLeft: needsAttn ? "2px solid " + t.text.danger : "2px solid transparent",
background: sel ? t.fill.secondary : needsAttn ? t.fill.dangerSubtle : "transparent",
cursor: "pointer",
fontSize: 11.5,
}}
>
<div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
<span style={{ color: needsAttn ? t.text.danger : statusColor(tk.status), flex: "none" }}>●</span>
<span title={SOURCE_LABEL[srcOfTask(tk)]} style={{ color: t.text.tertiary, flex: "none", display: "inline-flex" }}><SourceIcon id={srcOfTask(tk)} size={12} /></span>
<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tk.title}</span>
</div>
<div><StatusPill tone={stageLbl === "Gate" ? "warning" : stageLbl === "Deploy" ? "success" : "neutral"}>{stageLbl}</StatusPill></div>
<div style={{ display: "flex", gap: 3, overflow: "hidden" }}>{(uMatch ? uMatch.agents.slice(0, 2) : [{ name: tk.assignee.split(" ")[0], state: tk.status === "In progress" ? "running" : "done" }]).map((a) => <span key={a.name} style={{ fontSize: 10, padding: "1px 5px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: a.state === "running" ? t.text.success : a.state === "waiting" ? t.text.warning : t.text.tertiary, whiteSpace: "nowrap" }}>{a.state === "running" ? "● " : ""}{a.name}</span>)}</div>
<div>
<StatusPill tone={priorityTone(tk.priority)}>{tk.priority}</StatusPill>
</div>
<span style={{ fontSize: 11, color: t.text.tertiary, textAlign: "right" }}>{tk.edited}</span>
</div>
);
})}
</div>
) : null}

{activeTask && !(mv3 && ticketOpenMode === "a") ? (
<div
data-ticket-child={mv3 && ticketOpenMode === "b" ? "1" : undefined}
style={{
border: "1px solid " + t.border.subtle,
borderRadius: 8,
background: t.bg.subtle,
padding: 14,
display: "flex",
flexDirection: "column",
gap: 10,
}}
>
{mv3 && ticketOpenMode === "b" ? (
<div style={{ display: "flex", alignItems: "center", gap: 8, paddingBottom: 8, borderBottom: "1px solid " + t.border.subtle, fontSize: 12 }}>
<button type="button" onClick={() => setSelectedTaskId("")} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "2px 8px", color: t.text.primary, cursor: "pointer", fontSize: 11.5 }}>← Back</button>
<span style={{ color: t.text.tertiary }}>Tasks › <strong style={{ color: t.text.primary }}>{activeTask.id}</strong></span>
</div>
) : null}
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span style={{ fontSize: 10.5, letterSpacing: "0.06em", color: t.text.tertiary }}>PREVIEW · {activeTask.id}</span>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<AppButton onClick={() => openTicketDetail(activeTask.id, "Tasks")}>Pipeline detail</AppButton>
<AppButton primary onClick={() => openSession(activeTask.sessionId || orgSessions[0].id, "Tasks")}>Open agent</AppButton>
{mv3 && ticketOpenMode === "a" ? <button type="button" onClick={() => setSelectedTaskId("")} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "2px 7px", color: t.text.secondary, cursor: "pointer", fontSize: 11 }}>✕</button> : null}
</div>
</div>
<div style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.35 }}>{activeTask.title}</div>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<StatusPill tone="warning">{activeTask.status}</StatusPill>
<StatusPill tone={priorityTone(activeTask.priority)}>{activeTask.priority}</StatusPill>
<span style={{ fontSize: 11, color: t.text.tertiary }}>
{activeTask.assignee} · edited {activeTask.edited}
</span>
</div>
<div style={{ fontSize: 12, color: t.text.secondary, lineHeight: 1.5 }}>{activeTask.summary}</div>
<ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: t.text.secondary, lineHeight: 1.55 }}>
{activeTask.bullets.map((b) => (
<li key={b}>{b}</li>
))}
</ul>

<div
style={{
marginTop: "auto",
padding: 10,
borderRadius: 8,
border: "1px solid " + t.border.default,
background: t.bg.base,
display: "flex",
flexDirection: "column",
gap: 6,
}}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 11, fontWeight: 600 }}>Ticket Flow, Lease & Spend</span>
<SoonBadge />
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, fontSize: 11 }}>
<div>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Step</div>
<div>{activeTask.flowStep}</div>
</div>
<div>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Worktree</div>
<div>{activeTask.worktree}</div>
</div>
<div>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Spend</div>
<div>{activeTask.spend}</div>
</div>
</div>
</div>
</div>
) : null}
</div>
) : (
<div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(160px, 1fr))", gap: 10 }}>
{(["Not started", "In progress", "Review", "Done"] as TaskItem["status"][]).map((col) => {
const items = orgTasks.filter((tk) => tk.status === col || (col === "Review" && (tk.status === "To test" || tk.status === "To be deployed")));
return (
<div key={col} style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, fontWeight: 600 }}>
<span>{col}</span>
<span style={{ color: t.text.tertiary }}>{items.length}</span>
</div>
{items.map((tk) => (
<div
key={tk.id}
onClick={() => {
setSelectedTaskId(tk.id);
setTaskMode("list");
}}
style={{
padding: 8,
borderRadius: 7,
border: "1px solid " + t.border.subtle,
background: t.bg.base,
cursor: "pointer",
fontSize: 11.5,
display: "flex",
flexDirection: "column",
gap: 5,
}}
>
<div style={{ fontWeight: 500 }}>{tk.title}</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<StatusPill tone={priorityTone(tk.priority)}>{tk.priority}</StatusPill>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{tk.id}</span>
</div>
</div>
))}
</div>
);
})}
</div>
)}
</>
) : null}

{/* AGENTS — FLEET TREE + LOCAL/CLOUD FILTER + TERMINAL + TICKET CONTEXT */}
{view === "agentchat" && mv2 ? (() => { const ag = qAgents.find((a) => a.id === agentId) || qAgents[0]; const ms = agentChats[ag.id] || [{ me: false, text: (AGENT_SUGG[ag.template] || AGENT_SUGG.Blank)[0] }]; return (
<AgentChat key={ag.id} agent={ag} msgs={ms}
onOpenTicket={(tid) => { setUSelectedId(tid); setView("tasks"); }}
onMakeTicket={(agName) => { setNtSource("internal"); setNtAssign(agName); setNtTitle(""); setNewTicketOpen(true); }}
onSend={(x) => {
  const isArchDelegation = ag.id === "security" && /architect|design|schema|contract|webhook/i.test(x);
  if (isArchDelegation) {
    const newId = "QB-I-" + (15 + unifiedTickets.length);
    const tkt: UnifiedTicket = { id: newId, title: x.slice(0, 64), source: "internal", stage: 0, apps: ["herolabs-backend"], owner: "Architect", delegatedBy: "Security", agents: [{ name: "Architect", role: "Owner", state: "running", line: "Drafting spec" }], prs: [], summary: "Delegated by Security from chat." };
    setUnifiedTickets((prev) => [tkt, ...prev]);
    setAgentChats((p) => ({ ...p, [ag.id]: [...ms, { me: true, text: x }, { me: false, text: "That's Architect's area — delegated as internal ticket " + newId + " to Architect.", ticketCard: { id: newId, title: tkt.title, to: "Architect", delegatedBy: "Security", stage: "Spec" } }] }));
  } else {
    const newId = "QB-I-" + (15 + unifiedTickets.length);
    const tkt: UnifiedTicket = { id: newId, title: x.slice(0, 64), source: "internal", stage: 1, apps: ["herolabs-backend"], owner: ag.name, agents: [{ name: ag.name, role: "Owner", state: "running", line: "Working on request" }], prs: [], summary: "Created directly from " + ag.name + " chat (Internal)." };
    setUnifiedTickets((prev) => [tkt, ...prev]);
    setAgentChats((p) => ({ ...p, [ag.id]: [...ms, { me: true, text: x }, { me: false, text: "On it — created internal ticket " + newId + " so you can track my progress in Tickets.", ticketCard: { id: newId, title: tkt.title, to: ag.name, stage: "Dev" } }] }));
  }
}}
onUpdate={(pt) => setQAgents((l) => l.map((a) => (a.id === ag.id ? { ...a, ...pt } : a)))}
onClear={() => { setAgentChats((p) => ({ ...p, [ag.id]: [{ me: false, text: "Context cleared. Memory notes kept." }] })); showToast("Context cleared for " + ag.name); }}
onArchive={() => { setQAgents((l) => l.map((a) => (a.id === ag.id ? { ...a, archived: !a.archived } : a))); showToast(ag.name + " archived"); setAgentId("lead"); }}
onDelete={() => { setQAgents((l) => l.filter((a) => a.id !== ag.id)); showToast(ag.name + " deleted"); setAgentId("lead"); }} />
); })() : null}
{view === "agents" && mv3 ? (() => {
const selStanding = qAgents.find((a) => a.id === selectedCleanAgent);
const selSession = orgSessions.find((s) => s.id === selectedCleanAgent) || orgSessions[0];
const attentionList = [
  ...orgSessions.filter((s) => s.status === "Waiting approval" || s.status === "PR Ready").map((s) => ({ id: s.id, kind: "ticket" as const, bucket: "Needs you" as const, name: s.ticket + " · " + s.name, sub: s.repo + " · " + s.host, status: s.status })),
  ...qAgents.filter((a) => !a.archived && a.id !== "lead").map((a) => ({ id: a.id, kind: "standing" as const, bucket: "Working" as const, name: a.name, sub: a.id === "architect" ? "QB-I-12 · Redesign webhook architecture" : "QB-I-14 · Dependency & secret audit", status: "Active" })),
  ...orgSessions.filter((s) => s.status !== "Waiting approval" && s.status !== "PR Ready").map((s) => ({ id: s.id, kind: "ticket" as const, bucket: "Working" as const, name: s.ticket + " · " + s.name, sub: s.repo + " · " + s.host, status: s.status })),
  ...qAgents.filter((a) => !a.archived && a.id === "lead").map((a) => ({ id: a.id, kind: "standing" as const, bucket: "Idle" as const, name: a.name, sub: "Standing by · 3 items in Needs you", status: "Idle" })),
].filter((r) => agentsFilterC === "all" ? true : r.kind === agentsFilterC);
return (
<div data-view="agents-clean" data-agents-layout={agentsLayout} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<div>
<div style={{ fontSize: 16, fontWeight: 600 }}>Agents <span style={{ fontSize: 11.5, color: t.text.tertiary, fontWeight: 400 }}>· {org.name} · D7 Layout {agentsLayout.toUpperCase()}</span></div>
<div style={{ fontSize: 11.5, color: t.text.tertiary }}>Standing agents and ticket workers in one clean Orca-style view.</div>
</div>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<span style={{ display: "inline-flex", border: "1px solid " + t.border.default, borderRadius: 7, overflow: "hidden" }}>
{([["a", "A · Sections"], ["b", "B · Master/detail"], ["c", "C · Attention"]] as const).map(([k, lbl]) => (
<button key={k} type="button" onClick={() => setAgentsLayout(k)} style={{ padding: "4px 9px", fontSize: 11, border: "none", cursor: "pointer", background: agentsLayout === k ? t.fill.secondary : "transparent", color: agentsLayout === k ? t.text.primary : t.text.tertiary }}>{lbl}</button>
))}
</span>
<AppButton onClick={() => setNewAgentOpen(true)}>+ New bot</AppButton>
</div>
</div>
{agentsLayout === "a" ? (
<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
<DeckCard title="Your agents">
<div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
{qAgents.filter((a) => !a.archived).map((a) => {
const curTkt = a.id === "architect" ? "QB-I-12 · Spec" : a.id === "security" ? "QB-I-14 · Review" : "Monitoring 3 gates";
return (
<button key={a.id} type="button" onClick={() => { setAgentId(a.id); setView("agentchat"); }} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, cursor: "pointer", fontSize: 12 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><AgentAvatar name={a.name} size={20} /><HarnessIcon harness={harnessOf(a.id)} size={13} /><strong>{a.name}</strong><span style={{ color: t.text.tertiary, fontSize: 11.5 }}>{curTkt}</span></span>
<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><StatusPill tone={a.id === "lead" ? "neutral" : "success"}>{a.id === "lead" ? "Ready" : "Active"}</StatusPill><span style={{ fontSize: 11, color: t.text.tertiary }}>Chat →</span></span>
</button>
);
})}
</div>
</DeckCard>
<DeckCard title="Working on tickets">
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
{unifiedTickets.map((tk) => {
const open = Boolean(expandedTicketRows[tk.id]);
return (
<div key={tk.id} style={{ borderRadius: 8, border: "1px solid " + t.border.subtle, background: t.bg.base, overflow: "hidden" }}>
<button type="button" onClick={() => setExpandedTicketRows((p) => ({ ...p, [tk.id]: !open }))} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", border: "none", background: "transparent", color: t.text.primary, cursor: "pointer", fontSize: 12 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ color: t.text.tertiary }}>{open ? "▾" : "▸"}</span><strong>{tk.id}</strong><span>{tk.title}</span><span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.subtle, color: tk.source === "internal" ? t.text.accent : t.text.tertiary }}>{tk.source === "internal" ? "Internal" : "Notion"}</span></span>
<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><StatusPill tone="neutral">{MV_FLOW[tk.stage]}</StatusPill><span style={{ fontSize: 11, color: t.text.tertiary }}>{tk.agents.length} agent{tk.agents.length === 1 ? "" : "s"}</span></span>
</button>
{open ? (
<div style={{ borderTop: "1px solid " + t.border.subtle, padding: "6px 10px 8px 26px", display: "flex", flexDirection: "column", gap: 5 }}>
{tk.agents.map((ag) => (
<div key={ag.name} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><HarnessIcon harness={harnessOf(ag.name)} size={12} /><strong>{ag.name}</strong> <span style={{ color: t.text.tertiary }}>· {ag.line}</span></span>
<StatusPill tone={ag.state === "running" ? "success" : ag.state === "waiting" ? "warning" : "neutral"}>{ag.state}</StatusPill>
</div>
))}
</div>
) : null}
</div>
);
})}
</div>
</DeckCard>
</div>
) : null}
{agentsLayout === "b" ? (
<div style={{ display: "grid", gridTemplateColumns: "250px minmax(0, 1fr)", gap: 12, minHeight: 430 }}>
<div style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", padding: "0 6px 4px" }}>YOUR AGENTS</div>
{qAgents.filter((a) => !a.archived).map((a) => (
<button key={a.id} type="button" onClick={() => setSelectedCleanAgent(a.id)} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderRadius: 6, border: "none", background: selectedCleanAgent === a.id ? t.fill.secondary : "transparent", color: t.text.primary, cursor: "pointer", fontSize: 12, marginBottom: 2 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><AgentAvatar name={a.name} size={18} /><HarnessIcon harness={harnessOf(a.id)} size={12} />{a.name}</span>
<span style={{ fontSize: 10, color: a.id === "lead" ? t.text.tertiary : t.text.success }}>●</span>
</button>
))}
</div>
<div style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 8 }}>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", padding: "0 6px 4px" }}>WORKING ON TICKETS</div>
{orgSessions.map((s) => (
<button key={s.id} type="button" onClick={() => setSelectedCleanAgent(s.id)} style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderRadius: 6, border: "none", background: selectedCleanAgent === s.id ? t.fill.secondary : "transparent", color: t.text.primary, cursor: "pointer", fontSize: 11.5, marginBottom: 2 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}><HarnessIcon harness={harnessOf(s.name)} size={12} />{s.ticket}</span>
<span style={{ fontSize: 10, color: s.status === "Waiting approval" ? t.text.warning : t.text.success }}>{s.status === "Waiting approval" ? "⏳" : "●"}</span>
</button>
))}
</div>
</div>
<DeckCard title={selStanding ? selStanding.name + " · Standing agent" : selSession.ticket + " · " + selSession.name}>
{selStanding ? (
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ fontSize: 12, color: t.text.secondary }}>{selStanding.role}</div>
<div style={{ padding: 10, borderRadius: 8, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 12 }}>Latest activity: {selStanding.id === "security" ? "Delegated QB-I-12 to Architect · auditing herolabs-backend dependencies." : selStanding.id === "architect" ? "Drafting ADR-014 for QB-I-12 webhook architecture." : "Watching 3 pending items in Needs you."}</div>
<div style={{ display: "flex", gap: 6 }}><AppButton primary onClick={() => { setAgentId(selStanding.id); setView("agentchat"); }}>Open full chat →</AppButton></div>
</div>
) : (
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}><StatusPill tone="success">{selSession.status}</StatusPill><StatusPill tone="neutral">{selSession.host}</StatusPill><StatusPill tone="neutral">⎇ {selSession.repo}</StatusPill></div>
<div style={{ padding: 10, borderRadius: 8, background: "#09090b", border: "1px solid " + t.border.default, fontFamily: "ui-monospace, monospace", fontSize: 11, color: "#d4d4d8", lineHeight: 1.55 }}>
{selSession.terminalLines.slice(0, 5).map((ln: string, idx: number) => <div key={idx}>{ln}</div>)}
</div>
<div style={{ display: "flex", gap: 6 }}><AppButton onClick={() => { setProjectName(selSession.repo); setView("project"); }}>Open PRs in {selSession.repo} →</AppButton><AppButton onClick={() => { setView("tasks"); }}>Open ticket {selSession.ticket}</AppButton></div>
</div>
)}
</DeckCard>
</div>
) : null}
{agentsLayout === "c" ? (
<DeckCard title="All agents · sorted by attention">
<div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
{([["all", "All"], ["standing", "Standing"], ["ticket", "Ticket agents"]] as const).map(([k, lbl]) => (
<button key={k} type="button" onClick={() => setAgentsFilterC(k)} style={{ padding: "3px 10px", borderRadius: 999, fontSize: 11, cursor: "pointer", border: "1px solid " + (agentsFilterC === k ? t.border.strong : t.border.subtle), background: agentsFilterC === k ? t.fill.secondary : "transparent", color: agentsFilterC === k ? t.text.primary : t.text.secondary }}>{lbl}</button>
))}
</div>
{(["Needs you", "Working", "Idle"] as const).map((bucket) => {
const rows = attentionList.filter((r) => r.bucket === bucket);
if (!rows.length) return null;
return (
<div key={bucket} style={{ marginBottom: 10 }}>
<div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.06em", color: bucket === "Needs you" ? t.text.warning : bucket === "Working" ? t.text.success : t.text.tertiary, marginBottom: 4 }}>{bucket.toUpperCase()} ({rows.length})</div>
{rows.map((r) => (
<div key={r.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, marginBottom: 4, fontSize: 12 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><HarnessIcon harness={harnessOf(r.name)} size={13} /><strong>{r.name}</strong> <span style={{ color: t.text.tertiary, fontSize: 11 }}>· {r.sub}</span></span>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}><StatusPill tone={r.kind === "standing" ? "accent" : "neutral"}>{r.kind === "standing" ? "Standing" : "Ticket"}</StatusPill><StatusPill tone={bucket === "Needs you" ? "warning" : bucket === "Working" ? "success" : "neutral"}>{r.status}</StatusPill></div>
</div>
))}
</div>
);
})}
</DeckCard>
) : null}
</div>
);
})() : null}
{view === "agents" && mv2 && !mv3 ? <Mv2AgentsBlock agents={qAgents} onChat={(id) => { setAgentId(id); setView("agentchat"); }} onPipeline={(id) => { pushBack("Agents view"); setView("factory"); startSupervise(id); }} /> : null}
{view === "agents" && !mv3 ? (
<div style={{ display: "grid", gridTemplateColumns: "215px minmax(280px, 1fr) 215px", gap: 12, flex: 1 }}>
<div style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary, letterSpacing: "0.05em", display: "flex", justifyContent: "space-between" }}><span>AGENTS · {org.name.toUpperCase()}</span><span>{filteredSessions.length}</span></div>
<div style={{ fontSize: 10.5, color: t.text.secondary, lineHeight: 1.4 }}>Grouped by status → where it runs → project. One row = one agent working on one ticket.</div>
<div style={{ display: "flex", gap: 4 }}>
{(["all", "local", "cloud"] as ("all" | "local" | "cloud")[]).map((fl) => (
<button key={fl} type="button" onClick={() => setAgentRuntimeFilter(fl)} style={{ flex: 1, padding: "3px 4px", borderRadius: 6, border: "1px solid " + (agentRuntimeFilter === fl ? t.border.strong : t.border.subtle), background: agentRuntimeFilter === fl ? t.fill.secondary : "transparent", color: agentRuntimeFilter === fl ? t.text.primary : t.text.secondary, fontSize: 10.5, cursor: "pointer", textTransform: "capitalize" }}>{fl}</button>
))}
</div>
{([
["WAITING ON YOU", (s: SessionItem) => s.status === "Waiting approval" || s.status === "PR Ready", t.text.warning],
["RUNNING · MAC MINI", (s: SessionItem) => s.runtime === "local" && s.status !== "Waiting approval" && s.status !== "PR Ready", t.text.success],
["RUNNING · CLAUDE CLOUD", (s: SessionItem) => s.runtime === "cloud" && s.status !== "Waiting approval" && s.status !== "PR Ready", t.text.accent],
] as [string, (s: SessionItem) => boolean, string][]).map(([label, pred, col]) => {
const list = filteredSessions.filter(pred);
const repos = Array.from(new Set(list.map((s) => s.repo)));
return (
<div key={label} style={{ borderTop: "1px solid " + t.border.subtle, paddingTop: 6 }}>
<div style={{ fontSize: 10, fontWeight: 600, letterSpacing: "0.05em", color: col, display: "flex", justifyContent: "space-between" }}><span>● {label}</span><span>{list.length}</span></div>
{list.length === 0 ? <div style={{ fontSize: 10.5, color: t.text.tertiary, padding: "4px 0 2px 10px" }}>Nothing here</div> : null}
{repos.map((rp) => (
<div key={rp} style={{ marginTop: 4 }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary, padding: "0 0 2px 6px" }}>▾ {rp}</div>
{list.filter((s) => s.repo === rp).map((s) => (
<button key={s.id} type="button" onClick={() => openSession(s.id)} style={{ width: "100%", textAlign: "left", padding: "4px 8px 4px 16px", borderRadius: 6, border: "none", background: activeSession?.id === s.id ? t.fill.secondary : "transparent", color: activeSession?.id === s.id ? t.text.primary : t.text.secondary, fontSize: 11.5, cursor: "pointer", display: "flex", justifyContent: "space-between", gap: 6 }}>
<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.runtime === "cloud" ? "☁ " : "▸ "}{s.ticket}</span><span style={{ fontSize: 10, color: t.text.tertiary, whiteSpace: "nowrap" }}>{s.status}</span>
</button>
))}
</div>
))}
</div>
);
})}
</div>

{activeSession ? (
<div style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.base, display: "flex", flexDirection: "column", overflow: "hidden" }}>
<div
style={{
padding: "8px 12px",
borderBottom: "1px solid " + t.border.default,
background: t.bg.subtle,
display: "flex",
alignItems: "center",
justifyContent: "space-between",
gap: 8,
flexWrap: "wrap",
}}
>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 12, fontWeight: 600 }}>{activeSession.name}</span>
<StatusPill tone={activeSession.runtime === "cloud" ? "accent" : "success"}>
{activeSession.runtime === "cloud" ? "Cloud" : "Local · " + activeSession.host}
</StatusPill>
{activeSession.runtime === "cloud" ? <SoonBadge label="Próximamente" /> : null}
</div>
<span style={{ fontSize: 11, color: t.text.tertiary }}>{activeSession.branch}</span>
</div>

{activeSession.runtime === "cloud" ? (
<div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
<div
style={{
padding: 12,
borderRadius: 8,
border: "1px solid " + t.border.default,
background: t.bg.subtle,
display: "flex",
flexDirection: "column",
gap: 8,
}}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<span style={{ fontSize: 12.5, fontWeight: 600 }}>Claude Cloud Session ({activeSession.ticket})</span>
<StatusPill tone="accent">{activeSession.status}</StatusPill>
</div>
<div style={{ fontSize: 11.5, color: t.text.secondary }}>
Runs in Anthropic cloud container without consuming Mac mini CPU/RAM. Quibo tracks branch{" "}
<code>{activeSession.branch}</code> and PR {activeSession.pr}.
</div>
<div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
<AppButton primary onClick={() => { setTeleportNotice("Comando listo: " + (activeSession.teleportCmd || "claude --teleport")); showToast("Prepared teleport to Mac mini"); }}>
Teleport to Mac mini
</AppButton>
<AppButton onClick={() => setTeleportNotice("Enlace de sesión: " + (activeSession.cloudUrl || "https://claude.ai/code"))}>
Open in claude.ai/code ↗
</AppButton>
</div>
{teleportNotice ? (
<div style={{ fontSize: 11, color: t.text.success, marginTop: 4 }}>{teleportNotice}</div>
) : null}
</div>

<div
style={{
padding: 12,
borderRadius: 8,
border: "1px solid " + t.border.subtle,
background: t.bg.subtle,
fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
fontSize: 11.5,
lineHeight: 1.6,
color: t.text.secondary,
whiteSpace: "pre-wrap",
flex: 1,
}}
>
{activeSession.terminalLines.join("\n")}
</div>
</div>
) : (
<div
style={{
padding: 14,
fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
fontSize: 11.5,
lineHeight: 1.65,
color: t.text.primary,
whiteSpace: "pre-wrap",
flex: 1,
}}
>
{activeSession.terminalLines.join("\n")}
</div>
)}

<div
style={{
padding: "8px 12px",
borderTop: "1px solid " + t.border.default,
background: t.bg.subtle,
display: "flex",
justifyContent: "space-between",
fontSize: 11,
color: t.text.tertiary,
}}
>
<span>Message {activeSession.name} or @mention files...</span>
<span>Claude · {org.profile}</span>
</div>
</div>
) : null}

{activeSession ? (
<div style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 12, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 12 }}>
<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 12, fontWeight: 600 }}>Ticket context</span>
<button
type="button"
onClick={() => openTicketDetail(activeSession.ticket, "Agents")}
style={{ background: "transparent", border: "none", color: t.text.accent, fontSize: 11, cursor: "pointer" }}
>
Pipeline ↗
</button>
</div>

<div style={{ padding: 9, borderRadius: 8, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 11.5, display: "flex", flexDirection: "column", gap: 5 }}>
<div>
<span style={{ color: t.text.tertiary }}>Ticket:</span>{" "}
<button
type="button"
onClick={() => openTicketDetail(activeSession.ticket, "Agents")}
style={{ background: "transparent", border: "none", padding: 0, color: t.text.accent, cursor: "pointer", textDecoration: "underline", fontSize: 11.5 }}
>
{activeSession.ticket}
</button>
</div>
<div><span style={{ color: t.text.tertiary }}>Runtime:</span> {activeSession.runtime === "cloud" ? "Claude Cloud" : activeSession.host}</div>
<div><span style={{ color: t.text.tertiary }}>Repo:</span> {activeSession.repo}</div>
{activeSession.pr ? <div><span style={{ color: t.text.tertiary }}>PR:</span> {activeSession.pr}</div> : null}
</div>

<div>
<div style={{ fontSize: 10, color: t.text.tertiary, letterSpacing: "0.06em", marginBottom: 6 }}>OTHER SESSIONS</div>
{orgSessions.map((s) => (
<div
key={s.id}
onClick={() => openSession(s.id)}
style={{
padding: "6px 8px",
borderRadius: 6,
background: s.id === activeSession.id ? t.fill.secondary : t.bg.base,
border: "1px solid " + t.border.subtle,
marginBottom: 5,
cursor: "pointer",
fontSize: 11,
}}
>
<div style={{ fontWeight: 500 }}>{s.name}</div>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>{s.host} · {s.ticket}</div>
</div>
))}
</div>
</div>

<div style={{ display: "flex", gap: 6 }}>
<AppButton primary onClick={() => { pushBack("Agents"); setView("needs"); }}>Open Needs you</AppButton>
<AppButton onClick={() => setView("home")}>Home</AppButton>
</div>
</div>
) : null}
</div>
) : null}

{/* FACTORY — PIPELINE (WITH CLICKABLE TICKET DETAIL), COSTS, SELF-EVALS, HEALTH */}
{view === "factory" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<span data-factory-title="1" style={{ fontSize: 16, fontWeight: 600 }}>{pipelineLabel}</span>
<span style={{ fontSize: 13, color: t.text.secondary }}>{org.name}</span>
<StatusPill tone="neutral">Sample data</StatusPill>
</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>
Factory control: Board · Runs · Costs · Self-evals · Health · Click any row to open ticket detail
</div>
</div>

<div style={{ display: "inline-flex", gap: 4, padding: 3, borderRadius: 8, background: t.bg.subtle, border: "1px solid " + t.border.default }}>
{(
[
["pipeline", "Board", "Live"],
["runs", "Runs", "Live"],
["costs", "Costs", "Soon"],
["evals", "Self-evals", "Soon"],
["health", "Health", "Live"],
] as [FactoryTab, string, string][]
).map(([tabId, label, tag]) => {
const active = factoryTab === tabId;
return (
<button
key={tabId}
type="button"
onClick={() => setFactoryTab(tabId)}
style={{
display: "inline-flex",
alignItems: "center",
gap: 5,
padding: "4px 10px",
borderRadius: 6,
border: "1px solid " + (active ? t.border.strong : "transparent"),
background: active ? t.fill.secondary : "transparent",
color: active ? t.text.primary : t.text.secondary,
fontSize: 11.5,
fontWeight: active ? 600 : 400,
cursor: "pointer",
}}
>
<span>{label}</span>
<span style={{ fontSize: 9.5, color: tag === "Parcial" ? t.text.accent : t.text.warning }}>{tag}</span>
</button>
);
})}
</div>
</div>

{/* SUPERVISE MODE */}
{factoryTab === "pipeline" && superviseRow ? (
<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<span style={{ fontSize: 14, fontWeight: 600 }}>Supervise · {superviseRow.id}</span>
<span style={{ fontSize: 12, color: t.text.secondary }}>{superviseRow.title}</span>
<StatusPill tone={superviseRow.runtime === "cloud" ? "accent" : "neutral"}>{superviseRow.runtime === "cloud" ? "Cloud · " + superviseRow.agent : "Local · " + worktreeOf(superviseRow.id)}</StatusPill>
<SoonBadge label="Próx." />
</div>
<AppButton onClick={() => setSuperviseId(null)}>← Back to Pipeline</AppButton>
</div>
<div style={{ display: "grid", gridTemplateColumns: "minmax(320px, 1fr) minmax(320px, 1fr)", gap: 12 }}>
<div style={{ border: "1px solid " + (takeOver ? t.text.accent : t.border.default), borderRadius: 10, background: t.bg.base, overflow: "hidden", display: "flex", flexDirection: "column" }}>
<div style={{ padding: "6px 10px", borderBottom: "1px solid " + t.border.default, background: t.bg.subtle, display: "flex", justifyContent: "space-between", fontSize: 11 }}>
<span style={{ fontWeight: 600 }}>{superviseRow.agent} · terminal</span>
<span style={{ color: takeOver ? t.text.accent : supStopped ? t.text.danger : supPaused ? t.text.warning : t.text.success }}>
{takeOver ? "Interactive · you have control" : supStopped ? "■ Stopped" : supPaused ? "❚❚ Paused" : "● Live · read-only mirror"}
</span>
</div>
<div style={{ padding: 12, height: 260, overflow: "hidden", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11, lineHeight: 1.6, color: t.text.primary, whiteSpace: "pre-wrap", display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
{mirror.map((ln, i) => (
<div key={i} style={{ color: ln.startsWith("> Omar") ? t.text.accent : ln.trim().startsWith("✓") ? t.text.success : t.text.primary }}>{ln}</div>
))}
{takeOver ? <div style={{ color: t.text.accent }}>omar@mac-mini {worktreeOf(superviseRow.id)} $ {pulse ? "▌" : " "}</div> : null}
</div>
</div>
<div style={{ border: "1px solid " + t.border.default, borderRadius: 10, background: t.bg.subtle, padding: 10 }}>
<div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>Live preview</div>
{renderPreview(superviseRow, true)}
</div>
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(140px, 1fr))", gap: 10 }}>
<div style={{ padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Current phase</div>
<div style={{ fontSize: 14, fontWeight: 600, marginTop: 3 }}>{superviseRow.phaseDetails.find((p) => p.state === "active" || p.state === "stuck")?.label || "—"}</div>
</div>
<div style={{ padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Elapsed</div>
<div style={{ fontSize: 14, fontWeight: 600, marginTop: 3, fontVariantNumeric: "tabular-nums" }}>{superviseRow.age} + {elapsed}s</div>
</div>
<div style={{ padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Cost so far</div>
<div style={{ fontSize: 14, fontWeight: 600, marginTop: 3, fontVariantNumeric: "tabular-nums" }}>€{(parseFloat(superviseRow.costEur.replace("€", "")) + elapsed * 0.003).toFixed(2)}</div>
</div>
<button
type="button"
onClick={() => { setSuperviseId(null); setSelectedPipelineId(superviseRow.id); setDrawerTab("changes"); }}
style={{ textAlign: "left", padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle, color: t.text.primary, cursor: "pointer" }}
>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Diff so far →</div>
<div style={{ fontSize: 14, fontWeight: 600, marginTop: 3 }}>{changesOf(superviseRow).files.length} files changed</div>
</button>
</div>
<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: 10, borderRadius: 8, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<input
type="text"
value={agentMsg}
onChange={(e: ChangeEvent<HTMLInputElement>) => setAgentMsg(e.target.value)}
placeholder={"Message " + superviseRow.agent + "…"}
style={{ flex: 1, minWidth: 200, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.default, background: t.bg.base, color: t.text.primary, fontSize: 11.5 }}
/>
<AppButton
primary
onClick={() => {
const msg = agentMsg.trim() || "Status update please";
setMirror((m) => [...m, "> Omar: " + msg]);
setAgentMsg("");
showToast("Message sent to " + superviseRow.agent);
}}
>
Message agent
</AppButton>
<AppButton onClick={() => { setSupPaused((p) => !p); showToast((supPaused ? "Resumed " : "Paused ") + superviseRow.agent); }}>{supPaused ? "Resume" : "Pause"}</AppButton>
<AppButton onClick={() => { setSupStopped(true); setMirror((m) => [...m, "■ Session stopped by Omar"]); showToast("Stopped " + superviseRow.agent); }}>Stop</AppButton>
<AppButton onClick={() => { setTakeOver((v) => !v); showToast(takeOver ? "Released terminal to agent" : "You took over the terminal"); }}>{takeOver ? "Release terminal" : "Take over terminal"}</AppButton>
</div>
</div>
) : null}

{/* TAB 1: PIPELINE */}
{factoryTab === "pipeline" && !superviseRow ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<StatusPill tone="accent">Parcial · hoy en panel derecho (quibo.quibo-factory, Q-318/Q-331/Q-348)</StatusPill>
{["All", "Running", "Needs review", "Stuck", "Merged"].map((st) => (
<button
key={st}
type="button"
onClick={() => setPipeFilter(st)}
style={{
padding: "3px 8px",
borderRadius: 6,
border: "1px solid " + (pipeFilter === st ? t.border.strong : t.border.subtle),
background: pipeFilter === st ? t.fill.secondary : "transparent",
color: pipeFilter === st ? t.text.primary : t.text.secondary,
fontSize: 11,
cursor: "pointer",
}}
>
{st}
</button>
))}
</div>
<input
type="text"
value={pipeSearch}
onChange={(e: ChangeEvent<HTMLInputElement>) => setPipeSearch(e.target.value)}
placeholder="Search ticket or PR..."
style={{
padding: "4px 8px",
borderRadius: 6,
border: "1px solid " + t.border.default,
background: t.bg.subtle,
color: t.text.primary,
fontSize: 11.5,
width: 170,
}}
/>
</div>

{filteredPipeline.some((r) => r.statusGroup === "Stuck") ? (
<div
style={{
padding: "9px 12px",
borderRadius: 8,
border: "1px solid " + t.text.danger,
background: t.fill.dangerSubtle,
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 10,
flexWrap: "wrap",
fontSize: 11.5,
}}
>
<div>
<strong style={{ color: t.text.danger }}>Stuck ticket:</strong>{" "}
<span style={{ color: t.text.primary }}>
{filteredPipeline.find((r) => r.statusGroup === "Stuck")?.id} —{" "}
{filteredPipeline.find((r) => r.statusGroup === "Stuck")?.stuckReason}
</span>
</div>
<div style={{ display: "flex", gap: 6 }}>
<AppButton onClick={() => setSelectedPipelineId(filteredPipeline.find((r) => r.statusGroup === "Stuck")?.id || null)}>
Inspect detail
</AppButton>
<AppButton
primary
onClick={() => {
const stuck = filteredPipeline.find((r) => r.statusGroup === "Stuck");
openGate(stuck?.gateId || "g-3", "Factory Pipeline");
}}
>
Open Needs you
</AppButton>
</div>
</div>
) : null}

{/* TICKET LIST + D11 DRAWER / CHILD VIEW / SPLIT PANE */}
<div
style={{
position: "relative",
display: "grid",
gridTemplateColumns: activePipeline && (!mv3 || ticketOpenMode === "c") ? "minmax(340px, 1.15fr) minmax(320px, 1fr)" : "1fr",
gap: 12,
alignItems: "start",
minHeight: activePipeline && mv3 && ticketOpenMode === "a" ? 480 : undefined,
}}
>
{!(activePipeline && mv3 && ticketOpenMode === "b") ? (
<div data-list-container="1" role="table" style={{ border: "1px solid " + t.border.subtle, borderRadius: 8, background: t.bg.subtle, overflowX: "auto" }}>
<div
style={{
display: "grid",
gridTemplateColumns: activePipeline && (!mv3 || ticketOpenMode === "c")
? "minmax(150px, 1.4fr) 128px 64px 54px"
: "minmax(200px, 1.5fr) 72px 146px 86px 58px 72px 82px 54px",
gap: 8,
padding: "8px 10px",
borderBottom: "1px solid " + t.border.default,
fontSize: 10.5,
color: t.text.tertiary,
}}
>
<span>Ticket</span>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? <span>Type</span> : null}
<span>Spec → Merge</span>
<span>Agent</span>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? <span>PR</span> : null}
<span>CI</span>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? <span>Review</span> : null}
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? <span style={{ textAlign: "right" }}>Age</span> : null}
</div>
{filteredPipeline.map((row) => {
const isStuck = row.statusGroup === "Stuck";
const isSel = activePipeline?.id === row.id;
return (
<div
key={row.id}
role="row"
tabIndex={0}
data-list-row="1"
data-pipeline-row={row.id}
onClick={() => {
setSelectedPipelineId(row.id);
setDrawerTab("overview");
setCiExpanded(true);
}}
onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => handleListRowKeyDown(e, () => {
setSelectedPipelineId(row.id);
setDrawerTab("overview");
setCiExpanded(true);
})}
style={{
display: "grid",
gridTemplateColumns: activePipeline && (!mv3 || ticketOpenMode === "c")
? "minmax(150px, 1.4fr) 128px 64px 54px"
: "minmax(200px, 1.5fr) 72px 146px 86px 58px 72px 82px 54px",
alignItems: "center",
gap: 8,
padding: "7px 10px",
borderBottom: "1px solid " + t.border.subtle,
background: isSel ? t.fill.secondary : isStuck ? t.fill.dangerSubtle : "transparent",
borderLeft: isStuck ? "2px solid " + t.text.danger : isSel ? "2px solid " + t.text.accent : "2px solid transparent",
fontSize: 11.5,
cursor: "pointer",
}}
>
<div style={{ minWidth: 0 }}>
<div style={{ fontWeight: 600, color: t.text.primary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
{row.id} · {row.title}
</div>
{isStuck && row.stuckReason ? (
<div style={{ fontSize: 10.5, color: t.text.danger, marginTop: 2 }}>{row.stuckReason}</div>
) : null}
{row.statusGroup === "Running" ? (
<div style={{ fontSize: 10.5, color: t.text.secondary, marginTop: 2, display: "flex", alignItems: "center", gap: 5, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>
<span style={{ width: 7, height: 7, borderRadius: 4, flex: "none", background: t.text.success, opacity: pulse ? 1 : 0.35, boxShadow: pulse ? "0 0 0 3px " + t.fill.successSubtle : "none", display: "inline-block" }} />
now doing: {NOW_DOING[row.id] || "working"}
</div>
) : null}
<div style={{ display: "flex", gap: 3, marginTop: 4, flexWrap: "wrap", alignItems: "center" }} onClick={(e: MouseEvent<HTMLDivElement>) => e.stopPropagation()}>
<span style={{ fontSize: 10, color: t.text.tertiary }}>🔗 {linksOf(row, cloudUrlOf(row)).length} links in ticket detail</span>
{row.statusGroup === "Running" ? (
<button
type="button"
onClick={() => startSupervise(row.id)}
style={{ height: 17, padding: "0 6px", borderRadius: 5, border: "1px solid " + t.text.success, background: t.fill.successSubtle, color: t.text.success, fontSize: 9.5, cursor: "pointer" }}
>
Supervise · Próx.
</button>
) : null}
</div>
</div>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? (
<div>
<StatusPill tone={row.kind === "bugfix" ? "warning" : row.kind === "feature" ? "accent" : "neutral"}>
{row.kind}
</StatusPill>
</div>
) : null}
<div>
<PhaseDots phases={row.phases} details={row.phaseDetails} />
</div>
<div>
<StatusPill tone={row.runtime === "cloud" ? "accent" : "neutral"}>
{row.runtime === "cloud" ? "Cloud" : "Local"}
</StatusPill>
</div>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? (
<span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11, color: t.text.secondary }}>
{row.pr}
</span>
) : null}
<div>
<StatusPill tone={row.ci === "Green" ? "success" : row.ci === "Failed" ? "danger" : row.ci === "Running" ? "warning" : "neutral"}>
{row.ci}
</StatusPill>
</div>
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? (
<div>
<StatusPill tone={row.review === "Approved" ? "success" : row.review === "Changes" ? "danger" : row.review === "Pending" ? "warning" : "neutral"}>
{row.review}
</StatusPill>
</div>
) : null}
{!(activePipeline && (!mv3 || ticketOpenMode === "c")) ? (
<span style={{ textAlign: "right", fontSize: 11, color: t.text.tertiary, fontVariantNumeric: "tabular-nums" }}>
{row.age}
</span>
) : null}
</div>
);
})}
</div>
) : null}

{/* TICKET DETAIL (D11: Mode B child view, Mode C split pane; Mode A renders in app-level right drawer) */}
{activePipeline && !(mv3 && ticketOpenMode === "a") ? (
<div
data-ticket-child={mv3 && ticketOpenMode === "b" ? "1" : undefined}
style={{
border: "1px solid " + t.border.subtle,
borderRadius: 8,
background: t.bg.subtle,
padding: 14,
display: "flex",
flexDirection: "column",
gap: 12,
}}
>
{mv3 && ticketOpenMode === "b" ? (
<div style={{ display: "flex", alignItems: "center", gap: 8, paddingBottom: 8, borderBottom: "1px solid " + t.border.subtle, fontSize: 12 }}>
<button type="button" onClick={() => setSelectedPipelineId(null)} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "2px 8px", color: t.text.primary, cursor: "pointer", fontSize: 11.5 }}>← Back</button>
<span style={{ color: t.text.tertiary }}>{pipelineLabel} › <strong style={{ color: t.text.primary }}>{activePipeline.id}</strong></span>
</div>
) : null}
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span style={{ fontSize: 11, fontWeight: 700, color: t.text.accent }}>{activePipeline.id}</span>
<StatusPill tone={activePipeline.kind === "bugfix" ? "warning" : "accent"}>{activePipeline.kind}</StatusPill>
<StatusPill tone={activePipeline.statusGroup === "Stuck" ? "danger" : activePipeline.statusGroup === "Merged" ? "success" : "neutral"}>
{activePipeline.statusGroup}
</StatusPill>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Age {activePipeline.age}</span>
</div>
<div style={{ fontSize: 14, fontWeight: 600, marginTop: 4 }}>{activePipeline.title}</div>
</div>
<button
type="button"
onClick={() => setSelectedPipelineId(null)}
style={{ background: "transparent", border: "1px solid " + t.border.default, borderRadius: 6, padding: "2px 7px", color: t.text.secondary, cursor: "pointer", fontSize: 11 }}
>
Close ✕
</button>
</div>

<div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", borderBottom: "1px solid " + t.border.default, paddingBottom: 8 }}>
{(
[
["overview", "Overview", false],
["changes", "Changes", true],
["links", "Links", true],
["preview", "Live preview", true],
] as [DrawerTab, string, boolean][]
).map(([id, label, soon]) => (
<button
key={id}
type="button"
onClick={() => setDrawerTab(id)}
style={{
display: "inline-flex",
alignItems: "center",
gap: 5,
padding: "4px 9px",
borderRadius: 6,
border: "1px solid " + (drawerTab === id ? t.border.strong : "transparent"),
background: drawerTab === id ? t.fill.secondary : "transparent",
color: drawerTab === id ? t.text.primary : t.text.secondary,
fontSize: 11.5,
fontWeight: drawerTab === id ? 600 : 400,
cursor: "pointer",
}}
>
{label}
{soon ? <span style={{ fontSize: 9.5, color: t.text.warning }}>Próx.</span> : null}
</button>
))}
{activePipeline.statusGroup === "Running" ? (
<span style={{ marginLeft: "auto" }}>
<AppButton primary onClick={() => startSupervise(activePipeline.id)}>Supervise · Próx.</AppButton>
</span>
) : null}
</div>

{drawerTab === "changes" ? renderChanges(activePipeline) : null}
{drawerTab === "preview" ? renderPreview(activePipeline, false) : null}
{drawerTab === "links" ? (
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
<div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 600 }}>
Links <SoonBadge label="Próx." />
</div>
{linksOf(activePipeline, cloudUrlOf(activePipeline)).map((l) => (
<div key={l.kind} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, fontSize: 11 }}>
<span style={{ color: t.text.tertiary, textTransform: "capitalize", minWidth: 70 }}>{l.kind}</span>
<span style={{ flex: 1, color: t.text.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 10.5 }}>
{l.internal ? "Agents › " + worktreeOf(activePipeline.id) : l.href}
</span>
{linkChip(activePipeline, l, false)}
</div>
))}
</div>
) : null}

{drawerTab === "overview" ? (
<>
{/* CURRENT AGENT + ACTIONS */}
<div
style={{
padding: 10,
borderRadius: 8,
background: t.bg.base,
border: "1px solid " + t.border.subtle,
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 8,
flexWrap: "wrap",
}}
>
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>CURRENT AGENT</div>
<div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2, fontSize: 12, fontWeight: 600 }}>
<span>{activePipeline.agent}</span>
<StatusPill tone={activePipeline.runtime === "cloud" ? "accent" : "neutral"}>
{activePipeline.runtime === "cloud" ? "Cloud" : "Local"}
</StatusPill>
</div>
</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
<AppButton primary onClick={() => openSession(activePipeline.sessionId, "Pipeline (" + activePipeline.id + ")")}>
{activePipeline.runtime === "cloud" ? "Open in claude.ai/code" : "Open terminal · " + worktreeOf(activePipeline.id)}
</AppButton>
<AppButton onClick={() => openTaskPreview(activePipeline.id, "Pipeline (" + activePipeline.id + ")")}>
Open spec
</AppButton>
{activePipeline.gateId ? (
<AppButton onClick={() => openGate(activePipeline.gateId!, "Pipeline (" + activePipeline.id + ")")}>
Open Needs you
</AppButton>
) : null}
</div>
</div>

{/* PHASE TIMELINE */}
<div>
<div style={{ fontSize: 10.5, color: t.text.tertiary, letterSpacing: "0.05em", marginBottom: 6 }}>PHASE TIMELINE</div>
<div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
{activePipeline.phaseDetails.map((ph) => (
<div
key={ph.label}
style={{
display: "grid",
gridTemplateColumns: "82px 72px 1fr 78px",
alignItems: "center",
gap: 6,
padding: "5px 8px",
borderRadius: 6,
background: t.bg.base,
border: "1px solid " + t.border.subtle,
fontSize: 11,
}}
>
<span style={{ fontWeight: 600 }}>{ph.label}</span>
<StatusPill tone={ph.state === "done" ? "success" : ph.state === "stuck" ? "danger" : ph.state === "active" ? "accent" : "neutral"}>
{ph.state}
</StatusPill>
<span style={{ color: t.text.secondary }}>{ph.actor}</span>
<span style={{ textAlign: "right", color: t.text.tertiary, fontVariantNumeric: "tabular-nums" }}>{ph.at}</span>
</div>
))}
</div>
</div>

{/* PR & EXPANDABLE CI CHECKS */}
<div style={{ padding: 10, borderRadius: 8, background: t.bg.base, border: "1px solid " + t.border.subtle }}>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
<strong>PR {activePipeline.pr}</strong>
<StatusPill tone={activePipeline.ci === "Green" ? "success" : activePipeline.ci === "Failed" ? "danger" : "warning"}>
CI: {activePipeline.ci}
</StatusPill>
</div>
<button
type="button"
onClick={() => setCiExpanded((e) => !e)}
style={{ background: "transparent", border: "none", color: t.text.secondary, fontSize: 11, cursor: "pointer" }}
>
{ciExpanded ? "Hide checks ▴" : "Show checks (" + activePipeline.ciChecks.length + ") ▾"}
</button>
</div>
{ciExpanded ? (
<div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
{activePipeline.ciChecks.map((ck) => (
<div key={ck.name} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, padding: "3px 0", borderTop: "1px solid " + t.border.subtle }}>
<span>
<span style={{ color: ck.status === "pass" ? t.text.success : ck.status === "fail" ? t.text.danger : t.text.warning, marginRight: 6 }}>
{ck.status === "pass" ? "✓" : ck.status === "fail" ? "✕" : "●"}
</span>
{ck.name}
</span>
<span style={{ color: t.text.tertiary, fontVariantNumeric: "tabular-nums" }}>{ck.duration}</span>
</div>
))}
</div>
) : null}
</div>

{/* REVIEW + COST + EVAL SUMMARY */}
<div style={{ fontSize: 11.5, color: t.text.secondary, lineHeight: 1.45 }}>
<strong style={{ color: t.text.primary }}>Review summary:</strong> {activePipeline.reviewSummary}
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, fontSize: 11 }}>
<div
onClick={() => setFactoryTab("costs")}
style={{ padding: 8, borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, cursor: "pointer" }}
>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Ticket cost →</div>
<div style={{ fontWeight: 600, marginTop: 2 }}>{activePipeline.costEur} · {activePipeline.tokens}</div>
</div>
<div
onClick={() => setFactoryTab("evals")}
style={{ padding: 8, borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, cursor: "pointer" }}
>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Self-eval →</div>
<div style={{ fontWeight: 600, marginTop: 2 }}>
{activePipeline.evalScore !== undefined ? activePipeline.evalScore + " / 100" : "Pending merge"}
</div>
</div>
<div
onClick={() => openTaskPreview(activePipeline.id, "Pipeline (" + activePipeline.id + ")")}
style={{ padding: 8, borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, cursor: "pointer" }}
>
<div style={{ color: t.text.tertiary, fontSize: 10 }}>Notion spec →</div>
<div style={{ fontWeight: 600, marginTop: 2 }}>Open in Tasks</div>
</div>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Links <span style={{ color: t.text.warning }}>Próx.</span></span>
{linksOf(activePipeline, cloudUrlOf(activePipeline)).map((l) => linkChip(activePipeline, l, false))}
</div>
</>
) : null}
</div>
) : null}
</div>
</>
) : null}

{/* TAB 2: COSTS */}
{factoryTab === "runs" ? (
<DeckCard title={"Live agent runs · " + org.name}>
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
{filteredSessions.map((s) => (
<div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", borderRadius: 7, border: "1px solid " + t.border.subtle, background: t.bg.base, fontSize: 12 }}>
<div><strong>{s.ticket}</strong> <span style={{ color: t.text.tertiary }}>· {s.repo} · {s.name}</span></div>
<div style={{ display: "flex", gap: 6, alignItems: "center" }}>
<StatusPill tone={s.runtime === "cloud" ? "accent" : "neutral"}>{s.host}</StatusPill>
<StatusPill tone={s.status === "Waiting approval" ? "warning" : "success"}>{s.status}</StatusPill>
<AppButton onClick={() => openSession(s.id, pipelineLabel)}>Open terminal</AppButton>
</div>
</div>
))}
</div>
</DeckCard>
) : null}
{factoryTab === "costs" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<SoonBadge label="Próximamente · el engine registrará uso por sesión" />
<div style={{ display: "inline-flex", gap: 4 }}>
{(["7d", "30d", "all"] as TimeRange[]).map((r) => (
<button
key={r}
type="button"
onClick={() => { setCostRange(r); setHoveredCostWeek(null); }}
style={{
padding: "3px 8px",
borderRadius: 6,
border: "1px solid " + (costRange === r ? t.border.strong : t.border.subtle),
background: costRange === r ? t.fill.secondary : "transparent",
color: costRange === r ? t.text.primary : t.text.secondary,
fontSize: 11,
cursor: "pointer",
}}
>
{r.toUpperCase()}
</button>
))}
</div>
</div>

<div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 1.1fr) minmax(260px, 1fr)", gap: 12 }}>
<DeckCard
title={"Spend (" + costRange.toUpperCase() + ")"}
badge={
hoveredCostWeek ? (
<StatusPill tone="accent">{hoveredCostWeek.week}: €{hoveredCostWeek.eur.toFixed(1)} · {hoveredCostWeek.tokensM}M tok</StatusPill>
) : (
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Hover bar for tokens</span>
)
}
>
<div style={{ display: "flex", alignItems: "flex-end", gap: 12, height: 130, paddingTop: 12 }}>
{costSeries.map((w) => {
const maxEur = Math.max(...costSeries.map((x) => x.eur));
const h = Math.max(18, Math.round((w.eur / maxEur) * 92));
const isHov = hoveredCostWeek?.week === w.week;
return (
<div
key={w.week}
onMouseEnter={() => setHoveredCostWeek(w)}
onMouseLeave={() => setHoveredCostWeek(null)}
style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, cursor: "pointer" }}
>
<span style={{ fontSize: 10, color: isHov ? t.text.primary : t.text.secondary, fontVariantNumeric: "tabular-nums" }}>€{w.eur.toFixed(1)}</span>
<div
style={{
width: "100%",
maxWidth: 40,
height: h,
borderRadius: "6px 6px 2px 2px",
background: isHov ? t.text.accent : t.dataviz.categorical[0],
}}
/>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{w.week}</span>
</div>
);
})}
</div>
</DeckCard>

<DeckCard title="Claude account quotas" actionLabel="Accounts & Quotas →" onAction={() => { pushBack("Factory Costs"); setView("accounts"); }}>
<div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 11.5 }}>
{[
["LH Enterprise (lh-prod)", 62, "Resets Wed 11:00", t.text.success],
["Omar Personal (qb-personal)", 28, "Resets Mon 09:00", t.text.accent],
].map(([name, pct, meta, col]) => (
<div key={String(name)}>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>{name}</span>
<span style={{ fontVariantNumeric: "tabular-nums" }}>{pct}% · {meta}</span>
</div>
<div style={{ height: 7, borderRadius: 4, background: t.fill.secondary, marginTop: 5, overflow: "hidden" }}>
<div style={{ width: String(pct) + "%", height: "100%", background: String(col) }} />
</div>
</div>
))}
</div>
</DeckCard>
</div>

<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(260px, 1fr))", gap: 12 }}>
<DeckCard title="Spend by agent (click to open session)">
<div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11.5 }}>
{FACTORY_COST_AGENTS[orgId].map((a) => (
<div
key={a.agent}
onClick={() => openSession(a.sessionId, "Factory Costs")}
style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, cursor: "pointer" }}
>
<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
<span>{a.agent}</span>
<StatusPill tone={a.runtime === "cloud" ? "accent" : "neutral"}>{a.runtime === "cloud" ? "Cloud" : "Local"}</StatusPill>
</div>
<span style={{ color: t.text.secondary, fontVariantNumeric: "tabular-nums" }}>{a.tickets} tk · {a.tokens} · <strong>{a.eur}</strong></span>
</div>
))}
</div>
</DeckCard>

<DeckCard title="Most expensive tickets (click for detail)">
<div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11.5 }}>
{FACTORY_EXPENSIVE.filter((x) => x.org === orgId).map((tk) => (
<div
key={tk.id}
onClick={() => openTicketDetail(tk.id, "Factory Costs")}
style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, cursor: "pointer" }}
>
<div style={{ minWidth: 0 }}>
<div style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tk.id} · {tk.title}</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>{tk.agent} · {tk.tokens} · {tk.rounds} review rounds</div>
</div>
<strong style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{tk.eur} →</strong>
</div>
))}
</div>
</DeckCard>
</div>
</>
) : null}

{/* TAB 3: SELF-EVALS */}
{factoryTab === "evals" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
<SoonBadge label="Próximamente · agente evaluador automático" />
<div style={{ display: "inline-flex", gap: 4 }}>
{(["7d", "30d", "all"] as TimeRange[]).map((r) => (
<button
key={r}
type="button"
onClick={() => { setEvalRange(r); setHoveredEvalWeek(null); }}
style={{
padding: "3px 8px",
borderRadius: 6,
border: "1px solid " + (evalRange === r ? t.border.strong : t.border.subtle),
background: evalRange === r ? t.fill.secondary : "transparent",
color: evalRange === r ? t.text.primary : t.text.secondary,
fontSize: 11,
cursor: "pointer",
}}
>
{r.toUpperCase()}
</button>
))}
</div>
</div>

<div style={{ display: "grid", gridTemplateColumns: "minmax(250px, 1fr) minmax(260px, 1.2fr)", gap: 12 }}>
<DeckCard
title={"Quality score trend (" + evalRange.toUpperCase() + ")"}
badge={
hoveredEvalWeek ? (
<StatusPill tone="success">{hoveredEvalWeek.week}: {hoveredEvalWeek.score} / 100</StatusPill>
) : (
<span style={{ fontSize: 10.5, color: t.text.tertiary }}>Hover bar</span>
)
}
>
<div style={{ display: "flex", alignItems: "flex-end", gap: 12, height: 125, paddingTop: 10 }}>
{evalSeries.map((pt) => {
const isHov = hoveredEvalWeek?.week === pt.week;
return (
<div
key={pt.week}
onMouseEnter={() => setHoveredEvalWeek(pt)}
onMouseLeave={() => setHoveredEvalWeek(null)}
style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4, cursor: "pointer" }}
>
<span style={{ fontSize: 10.5, color: t.text.primary, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{pt.score}</span>
<div
style={{
width: "100%",
maxWidth: 38,
height: Math.round(pt.score * 0.85),
borderRadius: "6px 6px 2px 2px",
background: isHov ? t.text.accent : pt.score >= 85 ? t.text.success : t.dataviz.categorical[0],
}}
/>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{pt.week}</span>
</div>
);
})}
</div>
</DeckCard>

<DeckCard title="Worst-performing prompts / agents">
<div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11.5 }}>
{FACTORY_WEAK_PROMPTS[orgId].map((w) => (
<div key={w.prompt} style={{ padding: "8px 10px", borderRadius: 8, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
<div>
<div style={{ fontWeight: 600, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11 }}>{w.prompt}</div>
<div style={{ fontSize: 11, color: t.text.secondary, marginTop: 2 }}>{w.issue}</div>
</div>
<div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
<StatusPill tone="warning">{w.avgScore} / 100</StatusPill>
<div style={{ fontSize: 10, color: t.text.tertiary, marginTop: 2 }}>{w.runs} runs</div>
</div>
</div>
))}
</div>
</DeckCard>
</div>

<DeckCard title="Closed ticket evaluations (click row for ticket detail)">
<div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11.5 }}>
{FACTORY_EVALS.filter((e) => e.org === orgId).map((e) => (
<div
key={e.id}
onClick={() => openTicketDetail(e.id, "Factory Self-evals")}
style={{
display: "grid",
gridTemplateColumns: "minmax(180px, 1.5fr) 74px 96px 80px 76px 84px",
alignItems: "center",
gap: 8,
padding: "7px 10px",
borderRadius: 7,
background: t.bg.base,
border: "1px solid " + t.border.subtle,
cursor: "pointer",
}}
>
<div style={{ minWidth: 0 }}>
<div style={{ fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.id} · {e.title}</div>
<div style={{ fontSize: 10, color: t.text.tertiary }}>{e.agent}</div>
</div>
<StatusPill tone={e.score >= 85 ? "success" : e.score >= 75 ? "warning" : "danger"}>{e.score} / 100</StatusPill>
<StatusPill tone={e.ciFirstPass ? "success" : "warning"}>{e.ciFirstPass ? "CI 1st try" : "CI retried"}</StatusPill>
<span style={{ color: t.text.secondary }}>{e.reviewRounds} rounds</span>
<StatusPill tone={e.reverted ? "danger" : "neutral"}>{e.reverted ? "Reverted" : "Kept"}</StatusPill>
<span style={{ textAlign: "right", color: t.text.secondary, fontVariantNumeric: "tabular-nums" }}>Spec {e.specAdherence}%</span>
</div>
))}
</div>
</DeckCard>
</>
) : null}

{/* TAB 4: HEALTH */}
{factoryTab === "health" ? (
<>
<StatusPill tone="accent">Parcial · salud de máquina ya existe en Home; cola y fallos repetidos aquí</StatusPill>

<div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(150px, 1fr))", gap: 10 }}>
{[
["Machines online", machineScope === "all" ? "2 / 2" : "1 / 1", "Mac mini + Tailscale"],
["Worker slots", org.workersUsed + " / " + org.workersMax, "16 GB RAM safe cap"],
["Queue depth", orgId === "lh" ? "4 ready" : "2 ready", "Notion synced 1s ago"],
["Stuck agents", "1 alert", orgId === "lh" ? "ET-3588 (Verify 3x)" : "Q-441 (vitest timeout)"],
].map(([k, v, sub]) => (
<div key={k} style={{ padding: 11, borderRadius: 10, border: "1px solid " + t.border.default, background: t.bg.subtle }}>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>{k}</div>
<div style={{ fontSize: 17, fontWeight: 700, marginTop: 4, color: k === "Stuck agents" ? t.text.danger : t.text.primary }}>{v}</div>
<div style={{ fontSize: 10.5, color: t.text.secondary, marginTop: 2 }}>{sub}</div>
</div>
))}
</div>

<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(260px, 1fr))", gap: 12 }}>
<DeckCard title="Machines & worker capacity" actionLabel="All Machines →" onAction={() => { pushBack("Factory Health"); setView("machines"); }}>
<div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11.5 }}>
<div
onClick={() => { pushBack("Factory Health"); setView("machines"); }}
style={{ padding: "8px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
>
<div>
<div style={{ fontWeight: 600 }}>Mac mini (100.110.82.11)</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>CPU {org.cpuPct}% · RAM {org.ramUsed} · Slots {org.workersUsed}/{org.workersMax}</div>
</div>
<StatusPill tone="success">Online</StatusPill>
</div>
<div style={{ padding: "8px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<div>
<div style={{ fontWeight: 600 }}>MacBook Pro (Tailscale runner)</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>orcad WS · Ready to pair</div>
</div>
<SoonBadge label="Próx." />
</div>
<div
onClick={() => openSession(orgId === "lh" ? "s-cloud-lh" : "s-cloud-qb", "Factory Health")}
style={{ padding: "8px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
>
<div>
<div style={{ fontWeight: 600 }}>Claude Cloud workers</div>
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>2 active containers · 0% local CPU</div>
</div>
<SoonBadge label="Próx." />
</div>
</div>
</DeckCard>

<DeckCard title="Repeated failures & stuck agents (click to inspect)">
<div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 11.5 }}>
<div
onClick={() => openTicketDetail(orgId === "lh" ? "ET-3588" : "Q-441", "Factory Health")}
style={{ padding: "9px 10px", borderRadius: 7, background: t.fill.dangerSubtle, border: "1px solid " + t.text.danger, cursor: "pointer" }}
>
<div style={{ fontWeight: 600, color: t.text.danger }}>
{orgId === "lh" ? "ET-3588 · auth.spec.ts (3x failed) →" : "Q-441 · QuiboAgentsView.test.tsx (2x timeout) →"}
</div>
<div style={{ fontSize: 11, color: t.text.primary, marginTop: 3 }}>
{orgId === "lh"
? "Worker paused automatically after 3 identical failures and opened an Agent question in Needs you."
: "Cloud session retrying mocked git ls-remote poll; teleport available to debug locally on Mac mini."}
</div>
</div>
<div style={{ padding: "8px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span>Stale Postgres leases</span>
<StatusPill tone="success">0 stale</StatusPill>
</div>
<div style={{ padding: "8px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span>Engine ↔ Notion sync lag</span>
<StatusPill tone="success">1s healthy</StatusPill>
</div>
</div>
</DeckCard>
</div>
</>
) : null}
</>
) : null}

{/* AUTOMATIONS — SELECTABLE TRIGGER + RUN HISTORY */}
{view === "automations" && mv2 ? <Mv2AutosBlock /> : null}
{view === "automations" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 16, fontWeight: 600 }}>Automations</span>
<SoonBadge label="Catch-up & drift guard por org · Próximamente" />
</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>
Select a trigger to inspect its run history · Rules owned by Quibo ({org.profile})
</div>
</div>
</div>

<DeckCard title={"Active triggers (" + orgAutos.length + ")"}>
<div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
{orgAutos.map((a) => {
const sel = activeAuto?.id === a.id;
return (
<div
key={a.id}
onClick={() => setSelectedAutoId(a.id)}
style={{
padding: "10px 12px",
borderRadius: 8,
border: "1px solid " + (sel ? t.text.accent : t.border.subtle),
background: sel ? t.fill.secondary : t.bg.base,
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 10,
flexWrap: "wrap",
cursor: "pointer",
}}
>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 12.5, fontWeight: 600 }}>{a.name}</span>
<StatusPill tone={a.triggerKind === "Webhook" ? "accent" : "neutral"}>{a.trigger}</StatusPill>
</div>
<div style={{ fontSize: 11.5, color: t.text.secondary, marginTop: 3 }}>{a.desc}</div>
</div>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 11, color: t.text.tertiary }}>{a.lastRun}</span>
<AppButton
onClick={() => {
toggleAuto(a.id);
}}
>
{a.active ? "Active" : "Paused"}
</AppButton>
</div>
</div>
);
})}
</div>
</DeckCard>

{activeAuto ? (
<DeckCard title={"Recent runs — " + activeAuto.name}>
<div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 11.5 }}>
{activeAuto.runs.map((r) => (
<div
key={r.at + r.summary}
style={{
display: "grid",
gridTemplateColumns: "74px 1fr 92px",
alignItems: "center",
gap: 8,
padding: "7px 10px",
borderRadius: 7,
background: t.bg.base,
border: "1px solid " + t.border.subtle,
}}
>
<span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", color: t.text.tertiary }}>{r.at}</span>
<span>{r.summary}</span>
<div style={{ textAlign: "right" }}>
<StatusPill tone={r.ok ? "success" : "danger"}>{r.ok ? "PASS · " + r.duration : "FAIL · " + r.duration}</StatusPill>
</div>
</div>
))}
</div>
</DeckCard>
) : null}
</>
) : null}

{/* ALL MACHINES */}
{view === "machines" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div>
<div style={{ fontSize: 16, fontWeight: 600 }}>All Machines</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>
Fleet capacity across local Mac mini, remote Tailscale runners and Claude Cloud
</div>
</div>
<AppButton onClick={() => { pushBack("All Machines"); setView("agents"); }}>Open Fleet Tree →</AppButton>
</div>

<div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(220px, 1fr))", gap: 12 }}>
<DeckCard title="Mac mini" badge={<StatusPill tone="success">Online · Local</StatusPill>}>
<div style={{ fontSize: 11.5, color: t.text.secondary, display: "flex", flexDirection: "column", gap: 6 }}>
<div>IP: 100.110.82.11 (Tailscale)</div>
<div>CPU: {org.cpuPct}% · RAM: {org.ramUsed}</div>
<div>Workers: {org.workersUsed} / {org.workersMax} active slots</div>
<div>Services: quibo-engine + orcad online</div>
</div>
<AppButton onClick={() => { setMachineScope("mini"); setView("home"); showToast("Focused Mac mini"); }}>Focus Mac mini</AppButton>
</DeckCard>

<DeckCard title="MacBook Pro" badge={<SoonBadge label="Runner emparejado · Próx." />}>
<div style={{ fontSize: 11.5, color: t.text.secondary, display: "flex", flexDirection: "column", gap: 6 }}>
<div>Transport: orcad WS over Tailscale</div>
<div>Role: Interactive Lead Agent + overflow workers</div>
<div>Status: Ready to pair from Settings → Remote Hosts</div>
</div>
<AppButton onClick={() => { setMachineScope("all"); setView("agents"); }}>Preview in Fleet Tree</AppButton>
</DeckCard>

<DeckCard title="Claude Cloud" badge={<SoonBadge label="Próximamente" />}>
<div style={{ fontSize: 11.5, color: t.text.secondary, display: "flex", flexDirection: "column", gap: 6 }}>
<div>Runtime: Anthropic cloud containers</div>
<div>Local CPU / RAM impact: 0% on Mac mini</div>
<div>Actions: Open claude.ai/code · Teleport to Mac mini</div>
</div>
<AppButton onClick={() => openSession(orgId === "lh" ? "s-cloud-lh" : "s-cloud-qb", "All Machines")}>Inspect cloud session</AppButton>
</DeckCard>
</div>
</>
) : null}

{/* ACCOUNTS & QUOTAS */}
{view === "accounts" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div>
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<span style={{ fontSize: 16, fontWeight: 600 }}>Accounts & Quotas</span>
<SoonBadge label="Próximamente · Fase 2" />
</div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>
Orca multi-account rate-limits + Quibo Postgres budget caps
</div>
</div>
<StatusPill tone="success">● Switch accounts automatically: ON</StatusPill>
</div>
<div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 11.5, color: t.text.tertiary }}>
<span>Manage in Settings:</span>
<AppButton onClick={() => { pushBack("Accounts & Quotas"); openYourSettings("profiles"); }}>AI Provider Accounts →</AppButton>
<AppButton onClick={() => { pushBack("Accounts & Quotas"); openOrgSettings("integrations"); }}>Integrations →</AppButton>
<AppButton onClick={() => { pushBack("Accounts & Quotas"); openYourSettings("notifications"); }}>Quota alerts →</AppButton>
</div>

<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(260px, 1fr))", gap: 12 }}>
<DeckCard title="LH Enterprise · Claude" badge={<StatusPill tone="success">Active for LH</StatusPill>}>
<div style={{ fontSize: 11.5, display: "flex", flexDirection: "column", gap: 8 }}>
<div>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>Weekly quota (lh-prod)</span>
<span>62% used · resets Wed 11:00</span>
</div>
<div style={{ height: 6, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}>
<div style={{ width: "62%", height: "100%", background: t.text.success }} />
</div>
</div>
<div>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>5-hour rolling window</span>
<span>14% used · resets in 2h 18m</span>
</div>
<div style={{ height: 6, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}>
<div style={{ width: "14%", height: "100%", background: t.text.accent }} />
</div>
</div>
</div>
</DeckCard>

<DeckCard title="Omar Personal · Claude" badge={<StatusPill tone="accent">Active for QB</StatusPill>}>
<div style={{ fontSize: 11.5, display: "flex", flexDirection: "column", gap: 8 }}>
<div>
<div style={{ display: "flex", justifyContent: "space-between", color: t.text.secondary }}>
<span>Weekly quota (qb-personal)</span>
<span>28% used · resets Mon 09:00</span>
</div>
<div style={{ height: 6, borderRadius: 3, background: t.fill.secondary, marginTop: 4, overflow: "hidden" }}>
<div style={{ width: "28%", height: "100%", background: t.text.accent }} />
</div>
</div>
<div style={{ fontSize: 11, color: t.text.tertiary }}>
Isolated by Orca profile — LH runs never consume personal quota unless approved.
</div>
</div>
</DeckCard>
</div>

<DeckCard title={"Quibo Postgres Budget Caps (" + org.name + ")"}>
<div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 12 }}>
{[
["Per-ticket soft / hard cap", "€3.00 warn · €5.00 pause & ask Omar", "Enforced"],
["Triage agent daily cap", "€0.45 / €2.00 used today", "Healthy"],
["Worker concurrency cap (Mac mini 16 GB)", org.workersUsed + " / " + org.workersMax + " active slots", "Safe"],
].map(([k, v, st]) => (
<div key={k} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 10px", borderRadius: 7, background: t.bg.base, border: "1px solid " + t.border.subtle }}>
<span style={{ color: t.text.secondary }}>{k}</span>
<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
<span style={{ fontVariantNumeric: "tabular-nums" }}>{v}</span>
<StatusPill tone="success">{st}</StatusPill>
</div>
</div>
))}
</div>
</DeckCard>
</>
) : null}

{view === "apps" ? (
<>
<div style={{ fontSize: 16, fontWeight: 600 }}>Apps <span style={{ fontSize: 11.5, color: t.text.tertiary, fontWeight: 400 }}>· {org.name}</span></div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(240px, 1fr))", gap: 12 }}>
{(orgId === "lh" ? MV_APPS.map((x) => [x.id, x.kind]) : org.repos.map((x) => [x.name, x.live + " live"])).map(([id, kind]) => {
const openPrs = APP_PRS.filter((p) => p.repo === id && p.state === "open").length;
const revPrs = APP_PRS.filter((p) => p.repo === id && p.state === "open" && p.review === "requested").length;
return (
<button key={id} type="button" onClick={() => { pushBack("Apps"); setProjectName(id); setView("project"); }} style={{ textAlign: "left", padding: 14, borderRadius: 10, border: "1px solid " + t.border.default, background: t.bg.subtle, color: t.text.primary, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<div><div style={{ fontSize: 14, fontWeight: 600 }}>⎇ {id}</div><div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 4 }}>{kind}</div></div>
<div style={{ display: "flex", gap: 6 }}>{openPrs ? <StatusPill tone="success">{openPrs} open PR{openPrs > 1 ? "s" : ""}</StatusPill> : null}{revPrs ? <StatusPill tone="accent">{revPrs} review</StatusPill> : null}</div>
</button>
);
})}
</div>
</>
) : null}
{/* PROJECT VIEW */}
{view === "project" && mv2 ? <Mv2AppBlock key={projectName + ":" + appDefaultTab} id={projectName} defaultTab={appDefaultTab} secretsMode={secretsMode} orgSecrets={orgSecrets} appSecrets={appSecrets} onAddAppSecret={(env, entry) => { setAppSecrets((p) => ({ ...p, [env]: [...(p[env] || []), entry] })); showToast("Saved " + entry.key + " in " + env); }} onTicket={(tid) => { if (mv3) { setUSelectedId(tid); setView("tasks"); } else if (FACTORY_PIPELINE.some((p) => p.id === tid)) openTicketDetail(tid, projectName); else { pushBack(projectName); setView("tasks"); setSelectedTaskId(tid); } }} /> : null}
{view === "project" && projectName ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div><div style={{ fontSize: 16, fontWeight: 600 }}>{projectName} <span style={{ fontSize: 11.5, color: t.text.tertiary, fontWeight: 400 }}>· {mv2 ? "app" : "project"} in {org.name}</span></div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>One repo: its agents, its tickets and its links. Click any row to open it.</div></div>
<div style={{ display: "flex", gap: 6 }}><AppButton onClick={() => { pushBack(projectName); setView("factory"); }}>Open in Pipeline</AppButton><AppButton onClick={() => { pushBack(projectName); setView("agents"); }}>All agents</AppButton></div>
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(220px, 1fr))", gap: 12 }}>
<DeckCard title={"Agents (" + orgSessions.filter((s) => s.repo === projectName || (org.id === "qb" && projectName === "quibo")).length + ")"}>
{orgSessions.filter((s) => s.repo === projectName || (org.id === "qb" && projectName === "quibo")).map((s) => (
<button key={s.id} type="button" onClick={() => openSession(s.id, projectName)} style={{ display: "flex", justifyContent: "space-between", width: "100%", textAlign: "left", fontSize: 11.5, padding: "6px 8px", marginBottom: 4, borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, cursor: "pointer" }}><span>{s.runtime === "cloud" ? "☁ " : "▸ "}{s.ticket}</span><span style={{ color: t.text.tertiary }}>{s.status}</span></button>
))}
{orgSessions.filter((s) => s.repo === projectName || (org.id === "qb" && projectName === "quibo")).length === 0 ? <div style={{ fontSize: 11.5, color: t.text.tertiary }}>No agents running on this project. Start one from a ticket.</div> : null}
</DeckCard>
<DeckCard title={"Tickets (" + orgPipeline.filter((x) => repoOf(x).endsWith("/" + projectName)).length + ")"}>
{orgPipeline.filter((x) => repoOf(x).endsWith("/" + projectName)).map((x) => (
<button key={x.id} type="button" onClick={() => openTicketDetail(x.id, projectName)} style={{ display: "block", width: "100%", textAlign: "left", fontSize: 11.5, padding: "6px 8px", marginBottom: 4, borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.base, color: t.text.primary, cursor: "pointer" }}><b>{x.id}</b> <span style={{ color: t.text.tertiary }}>· {x.statusGroup}</span></button>
))}
{orgPipeline.filter((x) => repoOf(x).endsWith("/" + projectName)).length === 0 ? <div style={{ fontSize: 11.5, color: t.text.tertiary }}>No tickets in the pipeline for this project yet.</div> : null}
</DeckCard>
<DeckCard title="Links">
{[["GitHub repo", "https://github.com/" + (org.id === "qb" ? "omarjesusperezortiz/" : "Learning-Heroes/") + projectName], ["Open PRs", "https://github.com/" + (org.id === "qb" ? "omarjesusperezortiz/" : "Learning-Heroes/") + projectName + "/pulls"], ["CI runs", "https://github.com/" + (org.id === "qb" ? "omarjesusperezortiz/" : "Learning-Heroes/") + projectName + "/actions"]].map(([n, u]) => (
<a key={n} href={u} target="_blank" rel="noreferrer" style={{ display: "block", fontSize: 11.5, padding: "5px 0", color: t.text.accent, textDecoration: "none" }}>{n} ↗</a>
))}
</DeckCard>
</div>
</>
) : null}

{/* BOTS VIEW */}
{view === "bots" ? (
<>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
<div><div style={{ display: "flex", gap: 8, alignItems: "center" }}><span style={{ fontSize: 16, fontWeight: 600 }}>Bots</span><StatusPill tone="warning">Parcial</StatusPill></div>
<div style={{ fontSize: 11.5, color: t.text.tertiary, marginTop: 2 }}>Bots are how Quibo talks outside the app. Automations decide when; bots deliver.</div></div>
<AppButton onClick={() => { pushBack("Bots"); setView("automations"); }}>Automations →</AppButton>
</div>
<div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(220px, 1fr))", gap: 12 }}>
{BOTS[orgId].map((b) => (
<DeckCard key={b.id} title={b.name} badge={b.soon ? <SoonBadge label="Próx." /> : <StatusPill tone="success">Active</StatusPill>} actionLabel="Configure →" onAction={() => { pushBack("Bots"); setSettingsTab("integrations"); setView("settings"); }}>
<div style={{ fontSize: 11.5, color: t.text.secondary, display: "flex", flexDirection: "column", gap: 4 }}><span>{b.where}</span><span style={{ color: t.text.tertiary }}>{b.does}</span></div>
</DeckCard>
))}
</div>
</>
) : null}

{/* SETTINGS */}
{view === "settings" ? (
<>
<div style={{ fontSize: 15, fontWeight: 600 }}>Settings · {org.name}</div>
{renderSettingsPane()}
</>
) : null}
</div>
{(() => {
const activeInternal = selectedInternalId ? unifiedTickets.find((u) => u.id === selectedInternalId && u.source === "internal") || null : null;
const liveDrawer: { kind: "pipeline"; row: PipelineRow } | { kind: "task"; task: TaskItem } | { kind: "internal"; ticket: UnifiedTicket } | null =
  mv3 && ticketOpenMode === "a"
    ? (view === "factory" && factoryTab === "pipeline" && !superviseRow && activePipeline
        ? { kind: "pipeline", row: activePipeline }
        : view === "tasks" && taskMode === "list" && activeInternal
        ? { kind: "internal", ticket: activeInternal }
        : view === "tasks" && taskMode === "list" && activeTask
        ? { kind: "task", task: activeTask }
        : null)
    : null;
if (liveDrawer) lastDrawerRef.current = liveDrawer;
const snap = liveDrawer || lastDrawerRef.current;
const isOpen = Boolean(liveDrawer);
const closeDrawer = () => {
  setSelectedPipelineId(null);
  setSelectedTaskId("");
  setSelectedInternalId("");
  setDrawerExpanded(false);
};
const ticketId = snap ? (snap.kind === "pipeline" ? snap.row.id : snap.kind === "internal" ? snap.ticket.id : snap.task.id) : "";
const ticketTitle = snap ? (snap.kind === "pipeline" ? snap.row.title : snap.kind === "internal" ? snap.ticket.title : snap.task.title) : "";
const isInternal = snap?.kind === "internal";
const pRow = snap ? (snap.kind === "pipeline" ? snap.row : snap.kind === "task" ? orgPipeline.find((r) => r.id === snap.task.id) || null : null) : null;
const tItem = snap ? (snap.kind === "task" ? snap.task : snap.kind === "pipeline" ? orgTasks.find((tk) => tk.id === snap.row.id) || null : null) : null;
const uItem = snap ? (snap.kind === "internal" ? snap.ticket : unifiedTickets.find((u) => u.id === ticketId) || null) : null;
const srcId: SourceId = tItem ? srcOfTask(tItem) : "notion";
const stageIdx = uItem ? uItem.stage : pRow ? Math.max(0, pRow.phases.filter((p) => p === "done" || p === "active").length - 1) : tItem?.status === "Done" ? 6 : tItem?.status === "Review" ? 3 : tItem?.status === "To test" ? 2 : tItem?.status === "In progress" ? 1 : 0;
const stageName = MV_FLOW[Math.min(stageIdx, MV_FLOW.length - 1)] || "Dev";
const drawerAgents: { name: string; line: string; state: string; sessionId?: string }[] = uItem
  ? uItem.agents.map((a) => ({ name: a.name, line: a.line, state: a.state }))
  : pRow
  ? [{ name: pRow.agent, line: NOW_DOING[pRow.id] || pRow.statusGroup, state: pRow.statusGroup === "Stuck" ? "waiting" : pRow.statusGroup === "Merged" ? "done" : "running", sessionId: pRow.sessionId }]
  : tItem
  ? [{ name: tItem.assignee.split(" ")[0], line: tItem.flowStep, state: tItem.status === "In progress" ? "running" : "done", sessionId: tItem.sessionId }]
  : [];
const drawerPrs: { app: string; pr: string; ci: string; review: string }[] = pRow
  ? [{ app: orgId === "lh" ? "herolabs-frontend" : org.repos[0]?.name || "quibo", pr: pRow.pr, ci: pRow.ci, review: pRow.review }]
  : isInternal
  ? [{ app: orgId === "lh" ? "herolabs-backend" : org.repos[0]?.name || "quibo", pr: "Draft branch", ci: "Pending", review: "Internal" }]
  : [{ app: orgId === "lh" ? "herolabs-backend" : org.repos[0]?.name || "quibo", pr: "#2248", ci: "Green", review: "Pending" }];
const drawerLinks = pRow ? linksOf(pRow, cloudUrlOf(pRow)) : isInternal
  ? [
      { kind: "spec" as const, label: "ADR / spec · " + ticketId, url: "#" },
      { kind: "worktree" as const, label: "wt/" + ticketId.toLowerCase(), url: "#" },
    ]
  : [
      { kind: "notion" as const, label: "Notion spec · " + ticketId, url: "https://notion.so/" + ticketId },
      { kind: "worktree" as const, label: tItem?.worktree || "wt/" + ticketId.toLowerCase(), url: "#" },
    ];
const drawerActivity: { label: string; state: string; actor: string; at: string }[] = pRow
  ? pRow.phaseDetails
  : isInternal && uItem
  ? [
      ...(uItem.delegatedBy ? [{ label: "Delegated", state: "done", actor: uItem.delegatedBy + " → " + (uItem.owner || "Agent"), at: "10:02" }] : []),
      ...uItem.agents.map((ag, i) => ({ label: MV_FLOW[Math.min(uItem.stage, MV_FLOW.length - 1)], state: ag.state === "running" ? "active" : ag.state, actor: ag.name + " · " + ag.line, at: i === 0 ? "now" : "pending" })),
    ]
  : [
      { label: "Spec", state: "done", actor: "Architect", at: "09:40" },
      { label: tItem?.flowStep || "Dev", state: tItem?.status === "Done" ? "done" : "active", actor: tItem?.assignee || "Dev worker", at: tItem?.edited || "now" },
    ];
const drawerRuns = orgSessions.filter((s) => s.ticket === ticketId);
const displayRuns = drawerRuns.length > 0 ? drawerRuns : orgSessions.slice(0, 1);
const drawerSpend = tItem?.spend || (pRow ? "€1.42 / €5.00" : isInternal ? "€0.38 / €3.00" : "€0.85 / €5.00");
const drawerTokens = pRow ? "148k in · 22k out" : isInternal ? "41k in · 7.4k out" : "92k in · 14k out";
const openFullView = () => {
  setDrawerExpanded(false);
  setTicketOpenMode("b");
  if (snap?.kind === "pipeline") setSelectedPipelineId(snap.row.id);
  if (snap?.kind === "task") setSelectedTaskId(snap.task.id);
};
const computedWidth = drawerWidthPx ? drawerWidthPx + "px" : drawerExpanded ? "66%" : "40%";
return (
<aside
  data-ticket-drawer={isOpen ? "1" : "0"}
  data-drawer-open={isOpen ? "true" : "false"}
  data-drawer-expanded={drawerExpanded ? "true" : "false"}
  aria-hidden={!isOpen}
  style={{
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    width: computedWidth,
    minWidth: drawerExpanded ? 540 : 400,
    maxWidth: "82%",
    zIndex: 35,
    background: t.bg.base,
    borderLeft: "1px solid " + t.border.default,
    borderRadius: 0,
    boxShadow: isOpen ? "-8px 0 24px rgba(0,0,0,0.28)" : "none",
    transform: isOpen ? "translateX(0)" : "translateX(100%)",
    transition: drawerResizing ? "none" : "transform 200ms cubic-bezier(0.16, 1, 0.3, 1), width 200ms cubic-bezier(0.16, 1, 0.3, 1)",
    pointerEvents: isOpen ? "auto" : "none",
    display: "flex",
    flexDirection: "column",
  }}
>
  {/* Left-edge drag handle to resize */}
  <div
    data-drawer-resize="1"
    title="Drag to resize drawer"
    onMouseDown={(e: MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDrawerResizing(true);
    }}
    style={{
      position: "absolute",
      top: 0,
      left: -3,
      bottom: 0,
      width: 6,
      cursor: "col-resize",
      zIndex: 40,
      background: drawerResizing ? t.text.accent : "transparent",
      opacity: drawerResizing ? 0.5 : 1,
    }}
  />
  {snap ? (
  <>
    {/* Drawer Header */}
    <div style={{ padding: "12px 16px", borderBottom: "1px solid " + t.border.subtle, background: t.bg.subtle, display: "flex", flexDirection: "column", gap: 6, flex: "none" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          {isInternal ? (
            <span style={{ fontSize: 9.5, padding: "1px 6px", borderRadius: 999, border: "1px solid " + t.border.strong, color: t.text.accent }}>Internal</span>
          ) : (
            <span style={{ color: t.text.tertiary, display: "inline-flex" }}><SourceIcon id={srcId} size={13} /></span>
          )}
          <span style={{ fontSize: 11.5, fontWeight: 600, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", color: t.text.secondary }}>{ticketId}</span>
          <StatusPill tone={pRow?.statusGroup === "Stuck" ? "danger" : stageName === "Gate" ? "warning" : stageName === "Deploy" ? "success" : "accent"}>{stageName}</StatusPill>
          {pRow ? <span style={{ fontSize: 10.5, color: t.text.tertiary }}>{pRow.age}</span> : null}
          {isInternal && uItem?.delegatedBy ? <span style={{ fontSize: 10, color: t.text.warning }}>← {uItem.delegatedBy}</span> : null}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
          <button
            type="button"
            data-drawer-expand="1"
            onClick={() => { setDrawerWidthPx(null); setDrawerExpanded((v) => !v); }}
            style={{ background: drawerExpanded ? t.fill.secondary : "transparent", border: "1px solid " + (drawerExpanded ? t.border.strong : t.border.subtle), borderRadius: 6, padding: "3px 8px", color: t.text.primary, cursor: "pointer", fontSize: 11 }}
          >
            {drawerExpanded ? "Collapse ⤡" : "Expand ⤢"}
          </button>
          {!isInternal ? (
            <button
              type="button"
              data-drawer-fullview="1"
              onClick={openFullView}
              style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "3px 8px", color: t.text.secondary, cursor: "pointer", fontSize: 11 }}
            >
              Full view ↗
            </button>
          ) : null}
          <button
            type="button"
            data-drawer-close="1"
            aria-label="Close drawer"
            onClick={closeDrawer}
            style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 6, padding: "3px 8px", color: t.text.secondary, cursor: "pointer", fontSize: 11.5 }}
          >
            ✕
          </button>
        </div>
      </div>
      <div style={{ fontSize: 14.5, fontWeight: 600, color: t.text.primary, lineHeight: 1.35 }}>{ticketTitle}</div>
    </div>

    {/* Drawer Body — Compact by default (Stage, Agents, PRs); Full detail on Expand */}
    <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 15 }}>
      {/* 1. Stage stepper */}
      <div style={{ paddingBottom: 13, borderBottom: "1px solid " + t.border.subtle }}>
        <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>STAGE</div>
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
          {MV_FLOW.map((st, idx) => {
            const done = idx < stageIdx;
            const cur = idx === stageIdx;
            const stuck = cur && pRow?.statusGroup === "Stuck";
            return (
              <span key={st} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <span style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "3px 7px",
                  borderRadius: 5,
                  fontSize: 11,
                  fontWeight: cur ? 600 : 400,
                  border: "1px solid " + (stuck ? t.text.danger : cur ? t.border.strong : t.border.subtle),
                  background: stuck ? t.fill.dangerSubtle : cur ? t.fill.secondary : "transparent",
                  color: stuck ? t.text.danger : cur ? t.text.primary : done ? t.text.secondary : t.text.tertiary,
                }}>
                  <span style={{ fontSize: 8, color: stuck ? t.text.danger : done ? t.text.success : cur ? t.text.accent : t.text.tertiary }}>●</span>
                  {st}
                </span>
                {idx < MV_FLOW.length - 1 ? <span style={{ fontSize: 10, color: t.text.tertiary }}>›</span> : null}
              </span>
            );
          })}
        </div>
        {pRow?.statusGroup === "Stuck" && pRow.stuckReason ? (
          <div style={{ marginTop: 8, padding: "7px 9px", borderRadius: 6, border: "1px solid " + t.text.danger, background: t.fill.dangerSubtle, fontSize: 11.5, color: t.text.danger }}>
            {pRow.stuckReason}
          </div>
        ) : null}
      </div>

      {/* 2. Agents (with monochrome Orca harness logos) */}
      <div style={{ paddingBottom: 13, borderBottom: "1px solid " + t.border.subtle }}>
        <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>AGENTS ({drawerAgents.length})</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {drawerAgents.map((ag) => (
            <div key={ag.name} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "7px 9px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 12 }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                <HarnessIcon harness={harnessOf(ag.name)} size={13} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, color: t.text.primary }}>{ag.name}</div>
                  <div style={{ fontSize: 11, color: t.text.tertiary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ag.line}</div>
                </div>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
                <StatusPill tone={ag.state === "running" ? "success" : ag.state === "waiting" ? "warning" : "neutral"}>{ag.state}</StatusPill>
                <button
                  type="button"
                  onClick={() => {
                    const standing = qAgents.find((q) => q.name.toLowerCase() === ag.name.toLowerCase());
                    if (standing) { closeDrawer(); setAgentId(standing.id); setView("agentchat"); }
                    else openSession(ag.sessionId || pRow?.sessionId || tItem?.sessionId || orgSessions[0].id, ticketId);
                  }}
                  style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 5, padding: "2px 7px", fontSize: 10.5, color: t.text.secondary, cursor: "pointer" }}
                >
                  Open
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3. PRs summary */}
      <div style={{ paddingBottom: drawerExpanded ? 13 : 0, borderBottom: drawerExpanded ? "1px solid " + t.border.subtle : "none" }}>
        <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>PULL REQUESTS</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {drawerPrs.map((pr) => (
            <div key={pr.app + pr.pr} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "7px 9px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 12 }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 11.5, fontWeight: 600 }}>{pr.pr}</span>
                <span style={{ fontSize: 11.5, color: t.text.secondary }}>{pr.app}</span>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <StatusPill tone={pr.ci === "Green" ? "success" : pr.ci === "Failed" ? "danger" : "warning"}>CI: {pr.ci}</StatusPill>
                <StatusPill tone={pr.review === "Approved" ? "success" : pr.review === "Changes" ? "danger" : "neutral"}>{pr.review}</StatusPill>
              </div>
            </div>
          ))}
        </div>
      </div>

      {!drawerExpanded ? (
        <button
          type="button"
          data-drawer-expand-footer="1"
          onClick={() => { setDrawerWidthPx(null); setDrawerExpanded(true); }}
          style={{
            marginTop: 2,
            padding: "8px 10px",
            borderRadius: 6,
            border: "1px dashed " + t.border.subtle,
            background: "transparent",
            color: t.text.tertiary,
            fontSize: 11.5,
            cursor: "pointer",
            textAlign: "center",
          }}
        >
          Expand for links, full activity, runs &amp; costs ⤢
        </button>
      ) : (
        <div data-drawer-full-sections="1" style={{ display: "flex", flexDirection: "column", gap: 15 }}>
          {/* 4. Links */}
          <div style={{ paddingBottom: 13, borderBottom: "1px solid " + t.border.subtle }}>
            <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>LINKS</div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {pRow
                ? drawerLinks.map((l) => linkChip(pRow, l as TicketLink, false))
                : drawerLinks.map((l) => (
                    <button key={l.label} type="button" onClick={() => showToast("Opened " + l.label)} style={{ fontSize: 11, padding: "3px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, color: t.text.secondary, cursor: "pointer" }}>{l.label} ↗</button>
                  ))}
            </div>
          </div>

          {/* 5. Full Activity / Phase Timeline */}
          <div style={{ paddingBottom: 13, borderBottom: "1px solid " + t.border.subtle }}>
            <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>FULL ACTIVITY</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {drawerActivity.map((ev) => (
                <div key={ev.label + ev.actor + ev.at} style={{ display: "grid", gridTemplateColumns: "82px 66px 1fr 56px", alignItems: "center", gap: 6, padding: "5px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 11 }}>
                  <span style={{ fontWeight: 500, color: t.text.primary }}>{ev.label}</span>
                  <StatusPill tone={ev.state === "done" ? "success" : ev.state === "stuck" ? "danger" : ev.state === "active" ? "accent" : "neutral"}>{ev.state}</StatusPill>
                  <span style={{ color: t.text.secondary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.actor}</span>
                  <span style={{ textAlign: "right", color: t.text.tertiary, fontVariantNumeric: "tabular-nums" }}>{ev.at}</span>
                </div>
              ))}
            </div>
          </div>

          {/* 6. Live Runs */}
          <div style={{ paddingBottom: 13, borderBottom: "1px solid " + t.border.subtle }}>
            <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>RUNS ({displayRuns.length})</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {displayRuns.map((s) => (
                <div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 11.5 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><HarnessIcon harness={harnessOf(s.name)} size={12} /><strong>{s.name}</strong><span style={{ color: t.text.tertiary }}>· {s.host}</span></span>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <StatusPill tone={s.runtime === "cloud" ? "accent" : "neutral"}>{s.runtime === "cloud" ? "Cloud" : "Local"}</StatusPill>
                    <button type="button" onClick={() => openSession(s.id, ticketId)} style={{ background: "transparent", border: "1px solid " + t.border.subtle, borderRadius: 5, padding: "2px 7px", fontSize: 10.5, color: t.text.secondary, cursor: "pointer" }}>Terminal</button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 7. Costs & Spend */}
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: "0.06em", color: t.text.tertiary, marginBottom: 8 }}>COSTS</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, padding: "8px 10px", borderRadius: 6, border: "1px solid " + t.border.subtle, background: t.bg.subtle, fontSize: 11.5 }}>
              <div><div style={{ fontSize: 10, color: t.text.tertiary }}>Ticket spend</div><div style={{ fontWeight: 600, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>{drawerSpend}</div></div>
              <div><div style={{ fontSize: 10, color: t.text.tertiary }}>Tokens</div><div style={{ fontWeight: 500, marginTop: 2, fontVariantNumeric: "tabular-nums" }}>{drawerTokens}</div></div>
              <div><div style={{ fontSize: 10, color: t.text.tertiary }}>Worktree</div><div style={{ fontFamily: "ui-monospace, monospace", fontSize: 11, marginTop: 2 }}>{tItem?.worktree || "wt/" + ticketId.toLowerCase()}</div></div>
            </div>
          </div>
        </div>
      )}
    </div>
  </>
  ) : null}
</aside>
);
})()}
</div>
</div>

{/* BOTTOM STATUS BAR */}
<div
data-statusbar="1"
style={{
position: "relative",
height: 26,
padding: "0 12px",
borderTop: "1px solid " + t.border.default,
background: t.bg.subtle,
display: "flex",
alignItems: "center",
justifyContent: "space-between",
fontSize: 10.5,
color: t.text.tertiary,
fontVariantNumeric: "tabular-nums",
}}
>
{!mv3 ? (
<span>Used {org.cpuPct}% CPU · Mac mini · 100.110.82.11</span>
) : resMode === "a" && statusBarResOn ? (
<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
<button
type="button"
data-statusbar-resources="1"
onClick={() => setResPopOpen((o) => !o)}
style={{
display: "inline-flex",
alignItems: "center",
gap: 6,
padding: "2px 7px",
borderRadius: 5,
border: "1px solid " + (resPopOpen ? t.border.strong : "transparent"),
background: resPopOpen ? t.fill.secondary : "transparent",
color: org.ramFreePct < 30 ? t.text.warning : t.text.secondary,
fontSize: 10.5,
fontVariantNumeric: "tabular-nums",
cursor: "pointer",
}}
>
<span style={{ width: 6, height: 6, borderRadius: 3, background: org.ramFreePct < 30 ? t.text.warning : t.text.success }} />
<span>CPU {org.cpuPct}% · {org.ramFreePct}% RAM free</span>
{org.ramFreePct < 30 ? <span>· ⚠ RAM pressure</span> : null}
<span style={{ color: t.text.tertiary }}>{resPopOpen ? "▾" : "▴"}</span>
</button>
</div>
) : (
<span>
{org.name} · {ORG_MACHINES[orgId].filter((m) => m.online).length}/{ORG_MACHINES[orgId].length} hosts online
{resMode === "a" && !statusBarResOn ? " · Resource indicator off" : ""}
</span>
)}

{mv3 && resMode === "a" && statusBarResOn && resPopOpen ? (
<div
data-popover="statusbar-resources"
style={{
position: "absolute",
left: 10,
bottom: 32,
width: 344,
zIndex: 35,
borderRadius: 10,
border: "1px solid " + t.border.strong,
background: t.bg.subtle,
padding: 12,
boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
display: "flex",
flexDirection: "column",
gap: 8,
color: t.text.primary,
}}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
<span style={{ fontSize: 12, fontWeight: 600 }}>Resource usage · {org.name}</span>
<button type="button" onClick={() => setResPopOpen(false)} style={{ background: "transparent", border: "none", color: t.text.tertiary, cursor: "pointer", fontSize: 12 }}>✕</button>
</div>
{org.ramFreePct < 30 ? (
<div
data-ram-pressure-banner="1"
style={{
padding: "7px 9px",
borderRadius: 7,
border: "1px solid " + t.text.warning,
background: "rgba(212,163,0,0.10)",
color: t.text.warning,
fontSize: 11,
lineHeight: 1.35,
}}
>
<strong>⚠ RAM pressure</strong> · Mac mini has {org.ramFreePct}% RAM free (swap {org.swapUsed}). Pause extra workers or free memory to avoid OOM kills.
</div>
) : (
<div style={{ fontSize: 11, color: t.text.success }}>● Memory healthy across {org.name} hosts</div>
)}
<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
{ORG_MACHINES[orgId].map((m) => (
<div
key={m.id}
style={{
padding: "7px 9px",
borderRadius: 7,
background: t.bg.base,
border: "1px solid " + t.border.subtle,
display: "flex",
flexDirection: "column",
gap: 3,
}}
>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
<span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
<span style={{ width: 6, height: 6, borderRadius: 3, background: m.online ? t.text.success : t.text.tertiary, opacity: m.online ? 1 : 0.45 }} />
{m.name}
</span>
<span style={{ fontSize: 10, color: t.text.tertiary }}>{m.role}</span>
</div>
{m.online ? (
<div style={{ fontSize: 10.5, color: t.text.secondary, fontVariantNumeric: "tabular-nums" }}>
CPU {m.cpu} · RAM {m.ram} · Workers {m.workers}
</div>
) : (
<div style={{ fontSize: 10.5, color: t.text.tertiary }}>Offline · {m.lastSeen}</div>
)}
</div>
))}
</div>
<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 4, borderTop: "1px solid " + t.border.subtle, fontSize: 11 }}>
<button type="button" onClick={() => { setResPopOpen(false); openOrgSettings("machines"); }} style={{ background: "transparent", border: "none", padding: 0, color: t.text.accent, cursor: "pointer", fontSize: 11 }}>Org › Remote hosts →</button>
<button type="button" onClick={() => { setResPopOpen(false); setSettingsScope("you"); setSettingsTab("appearance"); setSettingsModalOpen(true); }} style={{ background: "transparent", border: "none", padding: 0, color: t.text.secondary, cursor: "pointer", fontSize: 11 }}>Appearance › Status bar</button>
</div>
</div>
) : null}

<span>
<span style={{ color: t.text.success }}>●</span> Engine · Notion synced · {org.agentsCount} agents
</span>
</div>

{/* ⌘K JUMP PALETTE MODAL */}
{cmdOpen ? (
<div
onClick={() => setCmdOpen(false)}
style={{
position: "absolute",
inset: 0,
background: "rgba(0,0,0,0.6)",
display: "flex",
alignItems: "flex-start",
justifyContent: "center",
paddingTop: 64,
zIndex: 20,
}}
>
<div
onClick={(e) => e.stopPropagation()}
style={{
width: 480,
maxWidth: "92%",
borderRadius: 12,
border: "1px solid " + t.border.strong,
background: t.bg.elevated,
overflow: "hidden",
display: "flex",
flexDirection: "column",
}}
>
<div style={{ padding: "10px 12px", borderBottom: "1px solid " + t.border.default, display: "flex", alignItems: "center", gap: 8 }}>
<input
type="text"
autoFocus
value={cmdQuery}
onChange={(e: ChangeEvent<HTMLInputElement>) => setCmdQuery(e.target.value)}
onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
if (e.key === "Escape") setCmdOpen(false);
}}
placeholder="Jump to ticket (ET-3541, Q-444), agent, or view..."
style={{
flex: 1,
background: "transparent",
border: "none",
outline: "none",
color: t.text.primary,
fontSize: 13,
}}
/>
<button
type="button"
onClick={() => setCmdOpen(false)}
style={{ background: t.fill.secondary, border: "none", borderRadius: 5, padding: "2px 6px", color: t.text.secondary, fontSize: 10.5, cursor: "pointer" }}
>
ESC
</button>
</div>

<div style={{ maxHeight: 320, overflowY: "auto", padding: 8, display: "flex", flexDirection: "column", gap: 8 }}>
<div>
<div style={{ fontSize: 10, color: t.text.tertiary, padding: "2px 8px 4px", letterSpacing: "0.06em" }}>TICKETS (PIPELINE)</div>
{cmdTickets.map((tk) => (
<button
key={tk.id}
type="button"
onClick={() => {
setCmdOpen(false);
openTicketDetail(tk.id, view);
}}
style={{
width: "100%",
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 8,
padding: "6px 8px",
borderRadius: 6,
border: "none",
background: "transparent",
color: t.text.primary,
fontSize: 12,
cursor: "pointer",
textAlign: "left",
}}
>
<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
<strong>{tk.id}</strong> · {tk.title}
</span>
<StatusPill tone={tk.runtime === "cloud" ? "accent" : "neutral"}>{ORGS[tk.org].short} · {tk.statusGroup}</StatusPill>
</button>
))}
</div>

<div>
<div style={{ fontSize: 10, color: t.text.tertiary, padding: "2px 8px 4px", letterSpacing: "0.06em" }}>AGENTS & SESSIONS</div>
{cmdSessions.map((s) => (
<button
key={s.id}
type="button"
onClick={() => {
setCmdOpen(false);
openSession(s.id, view);
}}
style={{
width: "100%",
display: "flex",
justifyContent: "space-between",
alignItems: "center",
gap: 8,
padding: "6px 8px",
borderRadius: 6,
border: "none",
background: "transparent",
color: t.text.primary,
fontSize: 12,
cursor: "pointer",
textAlign: "left",
}}
>
<span>{s.name} ({s.ticket})</span>
<StatusPill tone={s.runtime === "cloud" ? "accent" : "success"}>{s.host}</StatusPill>
</button>
))}
</div>
</div>
</div>
</div>
) : null}
</div>
{showProps ? <div style={{ marginTop: 14 }}><ProposalsPanel onPreview={handleProposalPreview} /></div> : null}
</Section>

<Section heading="2. Qué existe hoy vs Próximamente">
<Table
columns={["Pantalla / Capacidad", "Estado", "Detalle"]}
rows={[
["Shell: Org rail fijo + Top bar + ⌘K + Sidebar + Status bar", { text: "Construido hoy", tone: "success" }, "Org rail (QB/LH/⚙) siempre visible, incluso dentro de Settings."],
["Home — Control room (layout B Command Deck)", { text: "Construido hoy", tone: "success" }, "Needs you, Agents running, Sprint tasks (Notion), Recent automations y Machine health."],
["Needs you (cola de aprobaciones)", { text: "Parcial + Próximamente", tone: "warning" }, "Cola local construida; espejo en Slack y aprobaciones RBAC firmadas en Postgres son Próximamente."],
["Tasks (Notion lista + preview + tablero)", { text: "Parcial + Próximamente", tone: "warning" }, "Lista, filtros, búsqueda y preview construidos; panel de Ticket Flow, Lease y Spend es Próximamente."],
["Agents (Fleet Tree + terminal oscuro + Ticket context)", { text: "Parcial + Próximamente", tone: "warning" }, "Sesiones locales en Mac mini construidas; sesiones Claude Cloud (etiqueta Cloud, enlace claude.ai/code y Teleport) son Próximamente."],
["Factory (Pipeline · Costs · Self-evals · Health)", { text: "Parcial + Próximamente", tone: "warning" }, "Pipeline (Parcial: hoy en panel derecho quibo.quibo-factory, pasa a vista principal + Local/Cloud), Health (Parcial: hoy en Home), Costs y Self-evals (Próximamente)."],
["Automations", { text: "Parcial + Próximamente", tone: "warning" }, "Vista de triggers de Orca construida; catch-up tras reinicio y drift guard por org son Próximamente."],
["All Machines (multi-máquina)", { text: "Parcial + Próximamente", tone: "warning" }, "Selector de máquina y Fleet Tree construidos; runner MacBook emparejado por Tailscale y capacidad Claude Cloud son Próximamente."],
["Accounts & Quotas", { text: "Próximamente", tone: "warning" }, "Fase 2: cuotas semanales y ventana de 5 h por perfil Orca + topes de presupuesto en Postgres."],
["Settings + límite del wrapper de Orca", { text: "Construido hoy", tone: "success" }, "Cubre la barra lateral sin ocultar el org rail. Guard de CI (#458) y merge real con Orca (#466) activos."],
]}
/>
</Section>

<Section heading="3. Design system (tokens reales de Quibo)">
<Text>
Extraído de <code>src/renderer/src/assets/main.css</code> (tema oscuro de Orca/Quibo) y adaptado a los tokens de tema para que siempre sea legible sin fondos blancos fijos.
</Text>
<div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(110px, 1fr))", gap: 8, marginTop: 10 }}>
{[
["Canvas", "#0a0a0a", "Fondo principal"],
["Sidebar / Card", "#171717", "--card / --sidebar"],
["Secondary", "#262626", "--secondary / --muted"],
["Border", "white / 7%", "--border sutil"],
["Live / Review", "#16a34a", "Agentes y checks OK"],
["Progress / Gate", "#d4a300", "En curso / Próximamente"],
].map(([name, val, note]) => (
<div
key={name}
style={{
padding: 10,
borderRadius: 8,
border: "1px solid " + t.border.default,
background: t.bg.subtle,
fontSize: 11,
}}
>
<div style={{ fontWeight: 600, color: t.text.primary }}>{name}</div>
<div style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 10.5, color: t.text.secondary, marginTop: 2 }}>{val}</div>
<div style={{ fontSize: 10, color: t.text.tertiary, marginTop: 2 }}>{note}</div>
</div>
))}
</div>
</Section>
</Page>
);
}
