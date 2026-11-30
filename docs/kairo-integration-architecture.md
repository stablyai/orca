# Kairo integration architecture: Miotsu and portable application integrations

Status: architecture assessment for Task 012A-1. Research and documentation only; no production behavior was changed.

Evidence labels used below:

- **[VERIFIED]** observed in this checkout, its Git history, or its CI.
- **[PROPOSAL]** an architectural recommendation from this assessment.
- **[UNRESOLVED]** requires a Miotsu or operator decision before implementation.

## 1. Baseline and prerequisite state

### 1.1 Repository baseline

| Item                    | Value                                                                    | Evidence                                                 |
| ----------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- |
| Repository              | `Studio-Saelix/kairo`                                                    | `git remote -v`                                          |
| Baseline branch         | `main`                                                                   | `git branch --show-current` before branching             |
| Baseline commit         | `d29087eba225edadbfc72b82def3c1a936bad3a1`                               | `git rev-parse main`                                     |
| Working tree            | clean                                                                    | `git status --porcelain`                                 |
| `main` vs `origin/main` | identical (`0 0`)                                                        | `git rev-list --left-right --count origin/main...main`   |
| Upstream                | `stablyai/orca`, `upstream/main` at `3d92d957a7`                         | `git remote -v`, `git log`                               |
| Divergence              | 38 Kairo commits ahead of upstream; upstream 253 commits ahead of `main` | `git rev-list --left-right --count upstream/main...main` |
| Product package         | `kairo` version `1.4.214`                                                | `package.json`                                           |
| Node                    | 24                                                                       | `.node-version`                                          |

No upstream synchronization was performed; only `git fetch --all --prune` ran.

### 1.2 Main CI state

**[VERIFIED]** The latest push to `main` (merge of PR #14) passed the repository's main-blocking workflow: `Main blocking work guards`, run `46323671508`, success on 2026-11-29T23:30:23Z. [VERIFIED] Recent scheduled workflow runs include failures (`Computer-use macOS native`, run `46486750557`; `E2E refs/heads/main`, run `46320720026`), but they are not the main-blocking push gate and have no source change in this task.

### 1.3 Task 011A prerequisite

**[VERIFIED]** No in-repository task registry or document maps the identifier "011A" to a commit or PR. The only recent Kairo task-shaped work matching the prerequisite is PR #15, `fix(kairo): align agent instructions and CLI identity`:

- base `d29087eba225edadbfc72b82def3c1a936bad3a1` (exactly the baseline above);
- head `6b30f07a65ab418bf023a97a82b9e72454def11d`;
- all reported checks `SUCCESS`, merge state `CLEAN`, not a draft, **open and unmerged**;
- three commits adding agent-instruction and CLI-identity migration on top of `main`.

**Assessment:** the prerequisite is verified only as "PR ready and green". If Task 011A requires the change to be merged into `main`, the prerequisite is not satisfied. This audit proceeded because it is read-only and none of its findings depend on PR #15; the baseline does not contain those three commits.

### 1.4 Branch

Created `research/integration-architecture` from `main` at `d29087eba225edadbfc72b82def3c1a936bad3a1`.

## 2. Method

The assessment traces actual symbols, call paths, persisted state, RPC metadata, and CI checks. It does not assume a generic provider interface. Where the repository has no abstraction, that absence is reported as a finding rather than filled in by design.

Primary inspection areas:

- `src/main/{linear,jira,github,gitlab}` and `src/shared/{linear,jira,work-items,worktree,workspace-attachments}`;
- `src/main/ipc/{linear,jira}`, `src/preload/api/work-items/linear-bridge.ts`, `src/preload/index.ts`;
- `src/main/runtime/rpc/methods/integrations/{linear,jira}`, `src/main/runtime/integrations/{linear,jira}`;
- `src/cli/{linear,jira,mcp,skills,dispatch,specs}`;
- `src/main/credentials`, `src/shared/secure-storage`, `src/main/network`;
- `src/main/mcp-servers`, `src/main/plugins`, `docs/reference/plugin-*.md`;
- `src/main/skills/bundled-skill-install`, `skills/`, `skill-guides/`, `resources/skills`;
- `mobile/src/tasks` and the runtime mobile allowlist/routing tables.

## 3. Integration architecture map

### 3.1 Layer map

```text
Renderer (React)
  TaskPage / SourceBar / provider hooks / settings cards / composer
        |
        | window.<api> (preload bridge, narrow typed surface)
        v
Preload
  src/preload/index.ts, src/preload/api/**/*-bridge.ts, api-types.ts
        |
        | ipcRenderer.invoke('provider:verb', args)
        v
Main process (Electron)
  src/main/ipc/<provider>/*            desktop IPC handler groups
  src/main/<provider>/*                provider service, client, mapping, persistence
  src/main/credentials/*              encrypted credential + registry caches
        |
        +--> hosted HTTP(S) APIs (Linear GraphQL, Jira REST, GitHub/GitLab CLI)
        |
        +--> Runtime RPC server (src/main/runtime/rpc)
                 ^                    ^                     ^
                 |                    |                     |
              local CLI          paired desktop/mobile   plugin host (MCP)
```

### 3.2 Provider inventory

| Provider                         | Kind                          | Transport / credential                                              | Task-page support       | Agent CLI                            | Workspace link                                                   | Mobile  |
| -------------------------------- | ----------------------------- | ------------------------------------------------------------------- | ----------------------- | ------------------------------------ | ---------------------------------------------------------------- | ------- |
| GitHub                           | Code host + issue/PR provider | `gh` CLI; account binding resolves token into child env             | Yes                     | `kairo` worktree/PR commands; `gh`   | Numeric `linkedIssue` / `linkedPR`, `linkedWorkItem`             | Yes     |
| GitLab                           | Code host + issue/MR provider | `glab` CLI; account binding                                         | Yes                     | `kairo` worktree/MR commands; `glab` | Numeric `linkedGitLabIssue` / `linkedGitLabMR`, `linkedWorkItem` | Yes     |
| Linear                           | Issue tracker                 | `@linear/sdk` in-process; encrypted API key or Connect Linear login | Yes                     | `kairo linear ...`                   | `linkedLinearIssue*` plus generic `linkedWorkItem`               | Yes     |
| Jira                             | Issue tracker                 | In-process `fetch`; encrypted site token; Basic/Bearer; REST v2/v3  | Yes                     | `kairo jira ...`                     | Generic `linkedWorkItem` with `jiraIdentifier`                   | Yes     |
| Bitbucket / Azure DevOps / Gitea | Code host only                | Provider-specific API clients/tokens                                | No (PR/review surfaces) | Worktree/PR surfaces                 | Numeric PR fields                                                | Partial |
| Miotsu                           | Issue tracker (target)        | Not present                                                         | No                      | No                                   | No                                                               | No      |

**[VERIFIED]** The closed provider set is `type TaskProvider = 'github' | 'gitlab' | 'linear' | 'jira'` in `src/shared/work-items/task-providers.ts`. The same four-value set is repeated in renderer selection models and shared workspace-source naming.

## 4. Existing issue-management lifecycle

### 4.1 Linear (closest full-featured tracker)

**[VERIFIED]** Connection:

1. Renderer connect UI calls `window.api.linear.connect({ apiKey })` through `src/preload/api/work-items/linear-bridge.ts`.
2. Preload invokes IPC `linear:connect`, registered in `src/main/ipc/linear/register-handlers.ts`.
3. `src/main/linear/accounts/linear-account-client.ts` `connect()` creates an SDK client (`src/main/linear/requests/linear-sdk.ts`), reads `viewer` and `organization`, derives a workspace (`linear-workspace-record.ts`), and stores the API key through `saveWorkspaceToken()`.
4. `src/main/linear/accounts/linear-token-store.ts` writes an encrypted credential with `writeEncryptedCredential('Linear', path, apiKey)` from `src/main/credentials/integration-credential-file.ts`.
5. Workspace metadata is written to `linear-workspaces.json`; tokens live in `linear-tokens/*.enc` under `applicationHomePath()` (`src/shared/app-lifecycle/identity/application-home.ts`, product home `~/.kairo`). Legacy `linear-token.enc` and `linear-viewer.json` are migrated.
6. `getStatus()` returns viewer, workspaces, selection, `credentialError`, and `credentialProtection`; it never returns a token (`src/shared/linear/workspace-types.ts`).

**[VERIFIED]** Reads and writes:

- Renderer IPC groups: `src/main/ipc/linear/{issue,project,custom-view,team}-handlers.ts`.
- Main modules: `src/main/linear/issues/*`, `projects/*`, `teams/*`, `collections/*`, `custom-views/*`, `requests/*`.
- SDK requests pass through `recoverLinearQuery()` for bounded retry, tracing, and cancellation (`linear-request-recovery.ts`), a four-request concurrency gate (`linear-request-concurrency.ts`), and an uncapped-read budget (`linear-read-budget.ts`).
- Agent-facing reads use dedicated GraphQL and result caps: `read-issue-context.ts`, `issue-context-resolution.ts`, `src/shared/linear/agent-access.ts`.

**[VERIFIED]** Agent and CLI path:

- CLI handlers: `src/cli/linear/linear.ts` (`LINEAR_HANDLERS`), group registration `linear-handler-group.ts`, help specs `src/cli/specs/linear*.ts`.
- The CLI never reads stored credentials; `linear connect` reads a new key from stdin. All operations call the running app/daemon through `RuntimeClient.call('linear.*')`.
- RPC methods: `src/main/runtime/rpc/methods/integrations/linear/{linear,linear-agent-access,linear-issue-list-method,linear-project-create}.ts`.
- Permissions: `linear.connect`, `linear.disconnect`, `linear.selectWorkspace` are `accounts-admin`; reads and writes are `workspace` (`linear.ts` and `linear-agent-access.ts`).
- Runtime facade: `src/main/runtime/integrations/linear/runtime-linear-command-surface.ts` exposes a lazily loaded command surface to `OrcaRuntimeService`.

**[VERIFIED]** Issue-to-workspace and agent context:

- Task page opens the new-workspace composer with `linkedWorkItem` (provider `linear`, numeric placeholder `0`, `linearIdentifier`, title, URL) and `taskSourceContext`; see `use-task-page-composer-actions.ts` and `src/shared/new-workspace/workspace-source.ts`.
- The create request also carries `linkedLinearIssue`, `linkedLinearIssueWorkspaceId`, `linkedLinearIssueOrganizationUrlKey` (`quick-submit-preparation.ts`, `worktree-create-params.ts`), and main persists them in worktree metadata (`src/shared/worktree/meta-types.ts`).
- The agent draft prompt carries only the issue identity and URL for Linear, not the full issue body (`src/renderer/src/lib/work-items/linked-work-item-context.ts` `buildLinearLaunchContextBlock`).
- Full context is read by the agent through `kairo linear issue --current --full --json`, guided by `skill-guides/kairo-linear.md` and `skills/kairo-linear/SKILL.md`.
- `--current` resolves from `linkedLinearIssue*` in `src/main/linear/issues/context/worktree-current-issue.ts`.

**[VERIFIED]** Pull request association:

- `kairo linear attach --current --url <pr-url>` creates a link attachment; the skill prescribes one completion comment and a review-state move.
- No GitHub PR-watch code is Linear-specific; PR discovery/checks remain GitHub-side. The link is explicit, not inferred.

**[VERIFIED]** Authentication recovery:

- `isAuthError()` maps SDK authentication failures.
- `testConnection()` clears a refused token; status reports decryption failures without dropping metadata.
- A Connect Linear login (OAuth-style) can refresh through `src/main/host-oauth/host-oauth-refresh.ts`; this path is fed by the Orca cloud connector contract (`cloud/packages/connector-contract`), not by a standalone Miotsu-style service.

### 4.2 Jira (closest self-hosted precedent)

**[VERIFIED]** Connection:

1. `jira.connect` RPC (`src/main/runtime/rpc/methods/integrations/jira/jira.ts`) calls `connect()` in `src/main/jira/client.ts`.
2. `normalizeJiraSiteUrl()` (`site-identity.ts`) accepts a user-supplied HTTP(S) URL, rejects embedded credentials, strips path trailing slashes/query/hash.
3. Auth type resolves to `cloud` or `server`; credentials are verified against `/rest/api/{2,3}/myself` (`credential-verification.ts`).
4. A site ID is a truncated SHA-256 of normalized URL plus lowercase email (`getSiteId`), so the same account on the same site cannot collide with another.
5. The token is encrypted through the same `writeEncryptedCredential('Jira', ...)` path; sites live in `jira-sites.json`, tokens in `jira-tokens/*.enc`.
6. `getStatus()` reports sites, selection, credential errors, protection, and `supportsScopedTokens`; no token is exposed.

**[VERIFIED]** Transport:

- `src/main/jira/authenticated-request.ts` routes every request through `getMainHttpClient()` (`src/main/network/http-client.ts`), which is Electron/Chromium on desktop and Node `fetch` on headless hosts.
- Basic auth for email+token; Bearer for email-free server PATs.
- REST v3 for Cloud, v2 for Server/DC.
- `requestWithCredentials` and `jiraRequest` bound bodies where callers pass a cap; `readFetchResponseJsonWithinLimit` enforces size and JSON structural limits.
- Attachments enforce same-origin/site-path rules in `resolveBinaryRequestUrl`.
- A four-request queue exists per Jira module (`request-queue.ts`).

**[VERIFIED]** Agent and CLI path:

- CLI `src/cli/jira/jira.ts` and `jira-write.ts`; help specs `src/cli/specs/jira.ts`.
- RPC `jira.*` methods with `accounts-admin` for connect/disconnect/select and `workspace` for reads/writes.
- Jira has no `jira.issueContext` equivalent to Linear's; the skill composes reads from `jira issue`, `jira comment list`, etc.

**[VERIFIED]** Workspace link:

- Jira is represented through the generic `linkedWorkItem` plus `jiraIdentifier`; there is no dedicated `linkedJiraIssue` metadata field.
- `src/shared/workspace-attachments/workspace-linked-item-source-context.ts` adds a stronger match rule for Jira: site origin, site path, and project key must agree.

### 4.3 GitHub and GitLab contrast

**[VERIFIED]** GitHub and GitLab issue/PR providers use host CLIs and account binding rather than in-process API tokens:

- `src/main/github/issues/issues.ts` calls `ghExecFileAsync` (`gh api` / `gh issue view`).
- `src/main/github/accounts/gh-account-token.ts` resolves bound tokens into child environments only.
- GitLab has a parallel `glab`-based implementation under `src/main/gitlab`.
- `src/main/source-control/pull-request-linked-issue.ts` can load a linked issue only for GitHub or GitLab; other providers return `null`.

**Conclusion [VERIFIED]:** Kairo has four separate issue-provider implementations with two transport styles and two identity models. There is no shared `IssueProvider` interface, adapter registry, or common operation contract. `TaskProvider` is only a discriminated tag used by settings and selection; it does not dispatch to a polymorphic service.

## 5. Relevant source files and call paths

| Concern                        | Primary files / symbols                                                                                                                                                                                                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider tag and normalization | `src/shared/work-items/task-providers.ts` (`TaskProvider`, `TASK_PROVIDERS`, `normalizeTaskProviderSettings`)                                                                                                                                                                |
| Task source context            | `src/shared/work-items/task-source-context.ts` (`TaskSourceContext`, `normalizeTaskSourceContext`, `getTaskSourceCacheScope`)                                                                                                                                                |
| Provider identity              | `src/shared/work-items/task-provider-identity.ts` (`TaskProviderIdentity`, `normalizeTaskProviderIdentity`, `areTaskProviderIdentitiesEqual`)                                                                                                                                |
| Linked work item               | `src/shared/worktree/types.ts` (`WorkspaceLinkedItem`, `WorkspaceAttachment`), `src/shared/workspace-attachments/workspace-linked-item.ts`                                                                                                                                   |
| Worktree metadata              | `src/shared/worktree/meta-types.ts` (`linkedWorkItem`, `linkedItems`, `linkedTaskSourceContext`, `linkedLinearIssue*`)                                                                                                                                                       |
| Create/update RPC              | `src/shared/rpc-contract/workspaces/worktree-create-params.ts`, `worktree-params.ts`, `src/main/runtime/rpc/methods/workspaces/worktree-set-method.ts`                                                                                                                       |
| Credential storage             | `src/main/credentials/integration-credential-file.ts` (`writeEncryptedCredential`, `readStoredCredentialToken`, `CredentialDecryptionError`), `integration-token-file-cache.ts`, `integration-state-file-cache.ts`, `credential-file-io.ts`, `credential-file-protection.ts` |
| Secret backend                 | `src/shared/secure-storage/secret-store.ts`, `src/main/startup/main-process-preflight.ts` (`setSecretStore(new ElectronSecretStore())`), `src/main/orcad/credentials/*`                                                                                                      |
| HTTP transport                 | `src/main/network/http-client.ts`, `src/main/host/electron-http-client.ts`, `src/shared/network/fetch-response-body.ts`                                                                                                                                                      |
| Linear service                 | `src/main/linear/accounts/linear-account-client.ts`, `linear-token-store.ts`, `linear-workspace-registry.ts`, `issues/context/read-issue-context.ts`, `requests/linear-sdk.ts`                                                                                               |
| Jira service                   | `src/main/jira/client.ts`, `site-credential-store.ts`, `site-identity.ts`, `credential-verification.ts`, `authenticated-request.ts`                                                                                                                                          |
| Desktop IPC                    | `src/main/ipc/linear/register-handlers.ts`, `src/main/ipc/jira/register-handlers.ts`, lazy groups `lazy-linear-handlers.ts`, `lazy-jira-handlers.ts`                                                                                                                         |
| Preload boundary               | `src/preload/index.ts`, `src/preload/api/work-items/linear-bridge.ts`, `src/preload/api-types.ts`                                                                                                                                                                            |
| Runtime RPC                    | `src/main/runtime/rpc/core.ts` (`defineMethod`, `RpcMethodPermission`), `src/main/runtime/rpc/methods/integrations/{linear,jira}`, `src/main/runtime/rpc/methods/lazy-integration-rpc-method-groups.ts`                                                                      |
| Runtime facade                 | `src/main/runtime/integrations/linear/runtime-linear-command-surface.ts`, `runtime-linear-connection-commands.ts`; Jira equivalents under `src/main/runtime/integrations/jira`                                                                                               |
| CLI dispatch                   | `src/cli/dispatch/handler-group-manifest.ts`, `src/cli/linear/linear-handler-group.ts`, `src/cli/jira/jira-handler-group.ts`                                                                                                                                                 |
| CLI help specs                 | `src/cli/specs/{linear,linear-mcp,jira}.ts`, `src/cli/specs/index.ts`                                                                                                                                                                                                        |
| Settings UI                    | `src/renderer/src/components/settings/tasks/{TasksPane,TaskSourceLinearSetup,TaskSourceJiraSetup}.tsx`, `src/renderer/src/components/settings/integrations/IntegrationsPane.tsx`, `src/renderer/src/components/integrations/task-trackers/*`                                 |
| Task page                      | `src/renderer/src/components/task-page/TaskPage.tsx`, `SourceBar.tsx`, `linear/*`, `jira/*`                                                                                                                                                                                  |
| Agent prompt safety            | `src/renderer/src/lib/work-items/linked-work-item-context.ts` (`buildContainedLinkedContextBlock`, 12k cap, delimiter escaping)                                                                                                                                              |
| Skills                         | `skills/*/SKILL.md`, `skill-guides/*.md`, `src/main/skills/bundled-skill-install/*`, `src/cli/skills/*`, `resources/skills/current-manifest.json`                                                                                                                            |
| MCP host                       | `src/main/mcp-servers/mcp-host-list.ts`, `mcp-server-connection.ts`, `mcp-plugin-server-sync.ts`, `src/main/runtime/rpc/methods/mcp-servers.ts`, `src/cli/mcp/mcp-connect.ts`                                                                                                |
| Plugins                        | `docs/reference/plugin-manifest.md`, `plugin-host-api.md`, `plugin-authoring.md`, `src/shared/plugins/manifest/*`, `src/shared/plugins/contributions/*`                                                                                                                      |
| Mobile                         | `src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts`, `runtime-rpc-mobile-tracker-methods.ts`, `mobile/src/tasks/*`                                                                                                                                            |
| OAuth / SSRF precedent         | `src/main/bots/tool-oauth/secure-oauth-fetch.ts`, `oauth-endpoint-address.ts`, `bot-tool-oauth-discovery.ts`                                                                                                                                                                 |

## 6. Reusable infrastructure

### 6.1 Directly reusable for a Miotsu adapter

| Capability                     | Reuse target                                                                                  | Notes                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Encrypted credential file      | `writeEncryptedCredential`, `readStoredCredentialToken`, `CredentialDecryptionError`          | Same at-rest rules as Linear/Jira, including plaintext fallback warning.                |
| Credential and registry caches | `createIntegrationTokenFileCache`, `createIntegrationStateFileCache`, `inCredentialFileOrder` | Serializes writes and reports decrypt failures per record.                              |
| Per-instance file layout       | `applicationHomePath()` pattern from `linear-credential-paths.ts`, `site-credential-store.ts` | Suggested `miotsu-instances.json` + `miotsu-tokens/*.enc` is a [PROPOSAL], not present. |
| HTTP transport                 | `getMainHttpClient()`                                                                         | Desktop proxy/Chromium vs headless Node.                                                |
| Bounded JSON                   | `readFetchResponseJsonWithinLimit`, `readFetchResponseBytesWithinLimit`                       | Size and structural limits.                                                             |
| Retry/timeout patterns         | `recoverLinearQuery`, Jira `jira-read-failure` timeouts                                       | Provider-specific today; no shared wrapper.                                             |
| RPC method declaration         | `defineMethod` with explicit `permission`                                                     | Every method must choose a permission.                                                  |
| Lazy RPC groups                | `prefixRpcMethodGroup` in `lazy-integration-rpc-method-groups.ts`                             | Keeps provider code out of startup.                                                     |
| IPC lazy groups                | `src/main/ipc/lazy-ipc-handle-group.ts`, provider `lazy-*-handlers.ts`                        | Same pattern.                                                                           |
| Preload bridges                | `linear-bridge.ts` shape                                                                      | Thin `ipcRenderer.invoke` mapping; no credentials returned.                             |
| CLI handler groups             | `handler-group-manifest.ts`, provider groups and specs                                        | Lazy import, duplicate-key detection, help specs.                                       |
| Generic linked item            | `WorkspaceLinkedItem`, `linkedWorkItem`, `linkedItems`, `linkedTaskSourceContext`             | Avoids a new worktree metadata field for the first slice.                               |
| Provider identity              | `TaskProviderIdentity` discriminated union                                                    | Natural home for a stable Miotsu instance ID.                                           |
| Agent prompt containment       | `buildContainedLinkedContextBlock`                                                            | Delimiters, 12k cap, control-character escaping.                                        |
| Skill installation             | Bundled skill sources, install targets, `skills get` guides                                   | New skill ships as files; no new installer.                                             |
| MCP hosting                    | Host MCP list, credential relay, plugin MCP contributions, OAuth discovery                    | Zero-code path if Miotsu ships an MCP server.                                           |
| OAuth hardening                | `secureOAuthFetch`, `hostAddresses`, `isPublicAddress`                                        | Reusable patterns for discovery; currently named for OAuth.                             |

### 6.2 Reusable but not sufficient

- **Task page shell** (`TaskPage.tsx`) is a hard-coded forty-stage hook chain; adding a provider means adding a parallel chain, not registering a component.
- **Settings task pane** and **integration cards** are per-provider components with a shared presentation wrapper; a new card is small, but provider metadata is hard-coded.
- **Mobile task UI** switches on the same provider union and needs its own provider UI and routing entries.
- **Bot connectors** for Linear depend on the Orca cloud connector contract (`cloud/packages/connector-contract`, `src/main/connector-cloud/bots-cloud-client.ts`), not on the local Linear credential path. Treat this as a separate capability layer.

## 7. Extension strategy assessment

### A. Extend the existing integration provider mechanisms

Interpretation: add Miotsu as a fifth built-in `TaskProvider` and enter every existing provider branch (settings, task page, source bar, composer, mobile, CLI, worktree metadata), generalizing where needed.

| Criterion                  | Assessment                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Reuse                      | High: settings shell, task page patterns, RPC, IPC, CLI, skills, credential store.                          |
| Native functionality       | Full parity possible.                                                                                       |
| Agent / CLI accessibility  | Yes, through `kairo` RPC and bundled skills.                                                                |
| Security boundaries        | Same as Linear/Jira; no new boundary.                                                                       |
| Testing                    | Large: provider UI, RPC, CLI, metadata, mobile, version skew.                                               |
| Upstream conflict exposure | High: `TaskProvider` union and switches appear in shared and renderer files; upstream is 253 commits ahead. |
| Long-term maintenance      | High if each provider keeps bespoke branches; lower if an abstraction is later extracted.                   |
| Independent deployment     | Yes.                                                                                                        |
| Future portable discovery  | Possible, but discovery would be coupled to a Kairo-only provider shape.                                    |

### B. Implement Miotsu as a native plugin

Interpretation: ship a `trusted-worker` plugin with a sidebar panel and/or `contributes.mcpServers`.

| Criterion                  | Assessment                                                                                                                                                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse                      | Plugin install/consent, panel host, secrets store, MCP host and relay.                                                                                                                                                                                   |
| Native functionality       | **Insufficient.** `contributes.taskSources` is reserved and must be an empty array (`docs/reference/plugin-manifest.md`, `plugin-authoring.md`); plugins cannot add a task provider, task-page surface, built-in CLI command, or worktree link metadata. |
| Agent / CLI accessibility  | Agents can use a plugin-contributed MCP server if Miotsu ships one. The plugin cannot add `kairo` CLI commands; plugin commands are palette actions only.                                                                                                |
| Security boundaries        | Plugin secrets are stricter (fail closed without OS keyring; Linux `basic_text` is refused in `plugin-secrets-store.ts`). A trusted worker runs as the user and is not sandboxed.                                                                        |
| Testing                    | Small for the plugin itself, but cannot satisfy acceptance for native workflows.                                                                                                                                                                         |
| Upstream conflict exposure | Very low; plugin contracts are unchanged.                                                                                                                                                                                                                |
| Long-term maintenance      | Plugin API is Alpha; `taskSources` semantics are undefined and may change.                                                                                                                                                                               |
| Independent deployment     | Yes.                                                                                                                                                                                                                                                     |
| Future portable discovery  | Yes, inside the plugin, but disconnected from Kairo's provider model.                                                                                                                                                                                    |

**Verdict:** viable as a stopgap or optional complement (especially an MCP server), not as the foundation for replacing Linear in daily engineering workflows.

### C. Add a narrowly scoped native adapter alongside existing integrations

Interpretation: create a `miotsu` provider module that reuses the generic work-item, credential, RPC/IPC, CLI, and skill infrastructure, adds the minimum union members, and does **not** refactor Linear/Jira or build a universal provider abstraction.

| Criterion                  | Assessment                                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse                      | High: Jira's self-hosted URL + token + in-process HTTP pattern; generic linked item; credential caches; RPC/IPC/CLI/skill scaffolding. |
| Native functionality       | Covers connection, reads, agent CLI, workspace linkage first; UI parity can follow incrementally.                                      |
| Agent / CLI accessibility  | Yes: shared service behind RPC, same as Linear/Jira.                                                                                   |
| Security boundaries        | Same main-process boundary; can add stricter discovery validation without touching existing providers.                                 |
| Testing                    | Medium: credential/discovery/HTTP/mapping invariants plus CLI request builders; UI tests only for critical flows.                      |
| Upstream conflict exposure | Medium: unavoidable union edits, but provider logic stays in new directories and existing provider behavior is untouched.              |
| Long-term maintenance      | Medium; one more sibling adapter, with a later option to extract shared primitives if a third consumer proves it.                      |
| Independent deployment     | Yes.                                                                                                                                   |
| Future portable discovery  | Yes; the adapter consumes a language-independent Miotsu contract.                                                                      |

### D. Extract a shared provider abstraction first

Interpretation: define a universal issue-provider interface/SDK and migrate Linear, Jira, GitHub, and GitLab before adding Miotsu.

| Criterion                  | Assessment                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Reuse                      | Would reuse existing behavior only after a large refactor.                                                                     |
| Native functionality       | Delayed; no user-visible Miotsu support during the refactor.                                                                   |
| Agent / CLI accessibility  | Delayed.                                                                                                                       |
| Security boundaries        | Refactor risk across four providers and mobile.                                                                                |
| Testing                    | Very large regression surface.                                                                                                 |
| Upstream conflict exposure | Highest: rewrites upstream-owned provider code.                                                                                |
| Long-term maintenance      | Potentially lower later, but unproven now.                                                                                     |
| Independent deployment     | Yes, but slower.                                                                                                               |
| Future portable discovery  | A Kairo-internal abstraction does not make Miotsu portable to Hato/Sencho; the portable contract must live on the Miotsu side. |

**Verdict:** rejected for this task. There is no demonstrated requirement that the four current providers share one interface. Extracting one now would violate "extend before rewriting" and "remove before duplicating" without evidence.

### Strategy comparison summary

| Criterion             | A: full fifth provider | B: plugin             | C: narrow native adapter       | D: abstraction first |
| --------------------- | ---------------------- | --------------------- | ------------------------------ | -------------------- |
| Smallest safe change  | No                     | Yes, but insufficient | **Yes, sufficient foundation** | No                   |
| Native task workflows | Yes                    | No                    | Yes, incrementally             | Delayed              |
| Agent CLI + skill     | Yes                    | MCP only              | Yes                            | Delayed              |
| Worktree link         | Yes                    | No                    | Yes                            | Delayed              |
| Mobile                | Yes                    | No                    | Later slice                    | Delayed              |
| Upstream risk         | High                   | Very low              | Medium                         | Highest              |
| Standalone            | Yes                    | Yes                   | Yes                            | Yes                  |

## 8. Recommended strategy

**[PROPOSAL]** Adopt **Strategy C: a narrowly scoped native Miotsu adapter** that mirrors Jira's self-hosted shape and reuses Kairo's existing generic work-item and credential infrastructure. Treat Strategy A as the destination only for surfaces that require full task-page parity, and only after Miotsu's contract is verified. Keep Strategy B as an optional complement (an MCP server or a small panel), not the foundation. Do not start Strategy D.

Why this is the smallest viable solution:

1. **Jira already proves every hard part of a self-hosted tracker integration**: user-supplied URL, per-site encrypted token, Basic/Bearer auth, custom HTTP client, bounded JSON, status/error reporting, CLI/RPC, settings card, generic worktree link.
2. **No new dependency is needed.** Use `fetch` + Zod + existing bounded readers. Linear needs `@linear/sdk`; Miotsu does not. Avoiding an SDK also avoids orcad bundle work (`config/scripts/orcad-distribution/server-bundle/orcad-linear-sdk-package.mjs` exists specifically because the Linear SDK cannot be followed by the server bundle).
3. **The generic work-item model already carries what Miotsu needs**: provider tag, title, URL, numeric placeholder, repo ID, `linkedTaskSourceContext`, and a provider identity union. No new worktree metadata field is required for the first slice.
4. **Agent access follows a proven pattern**: CLI RPC + bundled skill. Issue text stays out of the launch prompt; the agent reads it explicitly.
5. **The plugin route cannot meet the acceptance criteria** without changing reserved plugin contracts, which this task forbids.
6. **A shared abstraction would be speculative.** Hato and Sencho are future consumers; their needs may differ. The portable part belongs in Miotsu's HTTP/JSON contract, not in a Kairo-internal SDK.

### 8.1 Where Miotsu code should live

[PROPOSAL] Keep the blast radius in new directories and minimal edits:

| Area                                                      | Proposed location                                                                            | Existing files touched                                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Shared Miotsu types, IDs, error codes, manifest schema    | `src/shared/miotsu/`                                                                         | `task-providers.ts`, `task-provider-identity.ts`, `worktree/types.ts`, `workspace-attachments/*` |
| Main service, discovery, HTTP client, credential/registry | `src/main/miotsu/`                                                                           | `src/main/ipc/lazy-*`, RPC lazy group                                                            |
| Desktop IPC handlers                                      | `src/main/ipc/miotsu/`                                                                       | IPC registration                                                                                 |
| Preload bridge                                            | `src/preload/api/work-items/miotsu-bridge.ts`                                                | `preload/index.ts`, `api-types.ts`                                                               |
| Runtime RPC and facade                                    | `src/main/runtime/rpc/methods/integrations/miotsu/`, `src/main/runtime/integrations/miotsu/` | lazy group, runtime surface                                                                      |
| CLI commands and help                                     | `src/cli/miotsu/`, `src/cli/specs/miotsu.ts`                                                 | handler manifest, spec index                                                                     |
| Renderer settings and task surfaces                       | `src/renderer/src/components/{settings,integrations,task-page}/miotsu/`                      | shared panes and provider switches                                                               |
| Skill                                                     | `skills/kairo-miotsu/SKILL.md`, `skill-guides/kairo-miotsu.md`                               | generated bundle sources/manifest                                                                |

No new file should be named `helpers`, `utils`, `common`, or `shared-stuff`; names should state the domain concept, per `AGENTS.md`.

## 9. Proposed Kairo integration boundaries

[PROPOSAL] The adapter should have explicit boundaries so future apps can reuse the model without sharing Kairo internals.

1. **Discovery boundary.** Main process only. Accepts a user-entered instance base URL, fetches one versioned manifest, validates it, and caches display metadata. Never sends a credential during discovery.
2. **Identity boundary.** A stable Miotsu instance ID is the primary key. URLs are attributes, not identity. The ID is stored in `TaskSourceContext.providerIdentity` and in the connection record.
3. **Credential boundary.** Tokens live only in encrypted credential files keyed by instance ID. Renderer status, agent prompts, logs, CLI output, and manifest caches never contain them.
4. **Provider service boundary.** `src/main/miotsu` exposes typed operations (connect, status, list, get, search, comment, transition, create, attach, resolve-current). It does not import renderer code and does not know about Kairo UI state.
5. **Transport boundary.** Desktop IPC and runtime RPC are two adapters over the same service. CLI, agents, mobile, and remote hosts use RPC; the desktop renderer uses IPC. Neither transport reimplements provider logic.
6. **Work-item boundary.** Miotsu data maps to `WorkspaceLinkedItem` + `TaskSourceContext` + `TaskProviderIdentity`. Kairo identifiers and cache scopes stay in Kairo; Miotsu payloads stay in Miotsu schemas.
7. **Agent boundary.** The launch prompt carries only identity and URL. Full issue content is fetched on demand by `kairo miotsu ...` under a skill that treats all fields as untrusted data. No issue content authorizes a write.
8. **Optional registry boundary.** A registry may help users find instances, but it is never consulted on the runtime path. Connections keep working from their direct instance URL when the registry is absent, slow, or wrong.

```text
User URL ──> discovery (main, no credential) ──> validated manifest + instance ID
                                                   │
                                                   ├──> non-secret connection metadata (0600 JSON)
                                                   └──> encrypted token (safeStorage, per instance ID)
                                                                 │
Miotsu HTTP API <── authenticated client (main) <── provider service <── IPC (renderer)
                                                                  └── RPC (CLI/agents/mobile/remote)
```

## 10. Portable discovery requirements

The contract must be language-independent: HTTPS + JSON, no Kairo-specific envelope, no shared SDK, no event bus, no auth broker. Field names and the document path are Miotsu's decision; the following are Kairo's requirements, not proposed Miotsu routes.

### 10.1 Required discovery behavior

| Requirement                | Detail                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User-supplied instance URL | The user enters the base URL of one Miotsu instance. Kairo does not require a registry or a global hostname.                                                                                          |
| One versioned document     | The instance exposes one stable discovery document containing a format version and the information below. Kairo refuses an unknown major rather than guessing.                                        |
| Application identity       | The document identifies the application as Miotsu and its application version, so Kairo can reject a different product answering at the URL.                                                          |
| Stable instance identity   | The document carries an opaque, immutable instance ID. It must survive host renames, port changes, restores, and URL changes. Kairo does not derive identity from the URL.                            |
| API base                   | The document names the API base used for authenticated calls. Same-origin is the default; a cross-origin base is a higher-risk case requiring explicit handling.                                      |
| Capabilities               | A versioned list or map of supported operations (at minimum: issue read, issue list/search, comment read/write, state transition, issue create, link attach). Kairo enables only advertised features. |
| Authentication             | Advertised methods and, where applicable, metadata needed to start the flow. A personal token is the minimum viable method; OAuth is optional and must not be assumed.                                |
| Identifier semantics       | Whether issue identifiers are numeric, strings, or composite; the stable machine identifier and the human key; the issue URL shape.                                                                   |
| Limits                     | Maximum page size, body length, attachment size, request rate, and any cursor/expiry rules that affect Kairo's caps.                                                                                  |
| Compatibility              | Minimum client behavior, deprecation markers, and additive-field policy.                                                                                                                              |

[UNRESOLVED] The exact discovery path, field names, signature (if any), and whether discovery itself requires authentication must be defined by Miotsu. Kairo should not invent them.

### 10.2 Validation and association

[PROPOSAL]

1. Fetch with a short deadline (for example 10–15 s), a small body cap (for example 256 KiB), a JSON content type check, and bounded JSON structure.
2. Validate required fields with a strict schema. Ignore unknown optional fields for forward compatibility, but never act on unknown fields.
3. Require a non-empty instance ID that is stable and opaque; reject missing or obviously URL-derived IDs.
4. Store the manifest version, instance ID, application version, API base, capability snapshot, fetch time, and a digest of the document.
5. Associate credentials with the instance ID, not the URL or display name.
6. If the URL changes but the instance ID matches, require re-verification before reusing a token.
7. If the instance ID changes, treat it as a new connection and do not reuse the old token.
8. Cache discovery metadata for display and offline status, but never treat the cache as authorization.

### 10.3 Authenticated communication

[PROPOSAL]

- Send the token only to the API base bound to the validated manifest.
- Default to same-origin. A cross-origin API base requires explicit user confirmation and HTTPS.
- Never forward the token across a redirect; reject cross-origin redirects that carry a credential.
- Map 401 to "reconnect required" without deleting the connection record; map 403 to a permission error; retry 408/429/5xx within a bounded budget; never retry a write without an idempotency key.
- Revoke locally on explicit disconnect. If Miotsu exposes remote revocation, call it before deleting the local token and report partial failure.
- Keep the connection usable when the optional registry is unavailable; the direct instance URL is authoritative.

### 10.4 Unsupported capabilities and incompatible versions

[PROPOSAL]

- Hide or disable unsupported operations; never simulate a write.
- If the manifest major is newer than Kairo supports, refuse new connections with an "update Kairo" message, but preserve existing connection metadata and token.
- If the manifest major is older but readable, enter a compatibility mode with only the advertised capabilities.
- Surface a capability diff in settings ("Miotsu supports X; this Kairo build supports Y").
- Never downgrade a write to a read silently. Report the limitation.

## 11. Security assessment

### 11.1 Existing mechanisms

| Area                        | Current mechanism                                                                                               | Evidence                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Credential encryption       | Electron `safeStorage`; encrypted file writes; plaintext fallback with a warning when encryption is unavailable | `credentials/integration-credential-file.ts`, `startup/main-process-preflight.ts`                           |
| At-rest status              | `credentialProtection` reports `plaintext` or unknown                                                           | `shared/linear/workspace-types.ts`, `shared/jira/jira-types.ts`                                             |
| Credential isolation        | Renderer status types contain no token; stored credentials are read only in main; CLI uses RPC                  | `linear-bridge.ts`, `workspace-types.ts`, `jira-types.ts`                                                   |
| Credential file permissions | Owner-only writes, atomic staging, per-path serialization                                                       | `credentials/credential-file-io.ts`, `protected-secret-persistence.ts`                                      |
| TLS                         | Electron/Node default trust; no per-integration CA setting                                                      | `network/http-client.ts`, `host/electron-http-client.ts`                                                    |
| Redirect handling           | OAuth uses manual redirects with origin checks; Jira gateway uses `redirect: 'error'`                           | `bots/tool-oauth/secure-oauth-fetch.ts`, `jira/authenticated-request.ts`                                    |
| SSRF guard                  | OAuth endpoint address lookup rejects private/non-public addresses unless the resource is private               | `bots/tool-oauth/oauth-endpoint-address.ts`, `secure-oauth-fetch.ts`                                        |
| Body limits                 | Bounded byte reader and JSON structural limits                                                                  | `shared/network/fetch-response-body.ts`                                                                     |
| Timeouts                    | OAuth 20 s; Linear 1 s retry budget and 20 s uncapped read budget; Jira read timeout helper                     | `secure-oauth-fetch.ts`, `linear-request-recovery.ts`, `linear-read-budget.ts`, `jira/jira-read-failure.ts` |
| RPC permissions             | Explicit permission per method; `accounts-admin` for connect/disconnect; `workspace` for reads/writes           | `runtime/rpc/core.ts`, `runtime/rpc/methods/integrations/*`                                                 |
| Mobile allowlist            | Mobile can call only methods in the mobile routing table                                                        | `runtime-rpc-mobile-method-routing.ts`, `runtime-rpc-mobile-tracker-methods.ts`                             |
| Log redaction               | Idempotent redaction of credentials, bearer tokens, URLs with userinfo                                          | `shared/observability/redactor.ts`                                                                          |
| Untrusted issue content     | Skill warns; launch prompt carries identity/URL; copy prompt uses delimiters, escaping, and a 12k cap           | `skill-guides/kairo-linear.md`, `linked-work-item-context.ts`                                               |

### 11.2 Gaps and requirements for Miotsu

| Risk                            | Current state                                                                                     | Requirement for Miotsu                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plaintext credential fallback   | Native integrations write plaintext when `safeStorage` is unavailable, with a warning and status. | Reuse the mechanism and surface protection. Decide whether Miotsu may refuse plaintext for new connections; that would be a deliberate usability/security tradeoff, not a silent change. [UNRESOLVED]       |
| HTTP self-hosted endpoints      | Jira accepts `http:` for self-hosted sites and sends tokens over it.                              | Default to HTTPS. Allow HTTP only for loopback/private addresses with explicit user confirmation. Never downgrade from HTTPS on redirect.                                                                   |
| SSRF from discovery             | Jira allows any user URL; OAuth has a public-address guard.                                       | A user-entered private URL is legitimate intent. Registry-supplied URLs and redirects must be public unless the user entered the private endpoint. Re-check every hop and block link-local/metadata ranges. |
| Redirect credential leak        | Jira hardens only the Atlassian gateway; generic redirects follow defaults.                       | Discovery and API calls use manual redirects, a small hop cap, and a hard rule: no credential to a different origin.                                                                                        |
| Oversized or malformed metadata | Bounded JSON helpers exist but are not applied to a manifest yet.                                 | Set a small manifest cap, depth/array limits, strict validation, and a clear "not a Miotsu manifest" error. Do not echo the body.                                                                           |
| Timeouts and hangs              | Provider-specific; no shared contract.                                                            | Define connect, read, and write deadlines; abort on caller disconnect; bound retries; never hold the UI on an unbounded fetch.                                                                              |
| Permission/revocation           | Connect/disconnect is `accounts-admin`; reads/writes are `workspace`; mobile allowlist.           | Mirror the permission split. Clear a locally refused token on 401, keep it on network errors, and make disconnect revoke locally even if remote revocation fails.                                           |
| Untrusted issue content         | Warnings and prompt containment exist; full text is fetched by the agent.                         | Schema-validate and cap every field before display or prompt use. Keep the launch prompt identity-only. Treat attachments, OCR, and comments as untrusted. No content authorizes a write.                   |
| Cross-profile credential scope  | Linear/Jira credentials are user-wide under `~/.kairo`, while settings are profile-scoped.        | Decide whether one Miotsu connection is shared across Kairo profiles or scoped per profile. Consistency favors user-wide; isolation favors profile-scoped. [UNRESOLVED]                                     |
| Error leakage                   | Redaction exists at sinks; provider error messages may include server text.                       | Never include tokens, headers, or full response bodies. Name only the origin and a bounded error code/message.                                                                                              |

No existing security mechanism should be weakened to simplify Miotsu.

## 12. Upstream compatibility

### 12.1 Measured exposure

[VERIFIED]

- Upstream is 253 commits ahead of `main`; Kairo is 38 commits ahead of upstream.
- `TaskProvider` is a closed union repeated in at least nine type declarations; the four provider values recur in about 100 `case` branches plus many equality checks across `src/`.
- The task page is a fixed forty-stage hook chain (`TaskPage.tsx`), not a registry.
- Mobile imports the shared `TaskProvider` type (`mobile/src/tasks/mobile-tasks-view-state-types.ts`).
- Linear's SDK is explicitly bundled for the headless server because `createRequire` cannot be followed by the server bundle (`src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts`, `config/scripts/orcad-distribution/server-bundle/orcad-linear-sdk-package.mjs`).

### 12.2 Risks and mitigations

| Risk                                          | Mitigation                                                                                                                                                                                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merge conflicts in shared unions and switches | Keep Miotsu logic in new directories; make existing-file edits additive and minimal; do not refactor Linear/Jira.                                                                                                                        |
| Older client / newer host                     | New provider values in settings are dropped by older normalizers (safe hide). New RPC methods are absent on old hosts; clients must handle `method_not_found`/`unsupported` and show Miotsu as unavailable rather than failing the page. |
| Newer client / older host                     | Do not send `miotsu` work-item metadata to a host that lacks the provider. Feature-detect via status/capability; keep the Miotsu workflow local to hosts that support it.                                                                |
| Persisted settings surprise                   | Adding Miotsu to `TASK_PROVIDERS` would make it visible by default. Use a one-shot migration flag like the existing `visibleTaskProvidersDefaultedForJira` if the operator wants it hidden until connected.                              |
| Wire compatibility                            | Provider values and linked-item fields are persisted and sent over RPC. Adding an optional field is additive; changing `number` semantics or replacing provider-specific fields is not.                                                  |
| Plugin contract                               | Do not add or populate `contributes.taskSources`; do not change plugin manifest/API behavior. A native adapter does not touch plugin contracts.                                                                                          |
| Linear compatibility                          | Leave `linkedLinearIssue*`, Linear RPC methods, credentials, and CLI behavior unchanged.                                                                                                                                                 |
| orcad packaging                               | Avoid a new SDK. If an SDK is ever required, add it to the orcad artifact list and packaging checks.                                                                                                                                     |
| Generated files                               | A new CLI command, RPC method, or skill requires regenerating `rpc-params-catalog.generated.ts`, bundled skill sources/guides, and the skill bundle manifest; CI verifies these.                                                         |

## 13. Missing information to verify in Miotsu

[UNRESOLVED] The following must be answered outside this repository before implementation. Each answer changes the adapter shape or the first slice.

### Discovery and identity

1. Is there a versioned machine-readable discovery document? At what stable location? Does it require authentication?
2. What is the exact versioning policy (major/minor, additive fields, deprecation window)?
3. Does every instance have a stable, opaque instance ID? Is it exposed in the manifest and in issue payloads?
4. Can an instance's URL change while its identity stays stable? Can instances be cloned or restored with the same ID?
5. Is the API base always the same origin as the instance URL? If not, how is it declared and authorized?
6. Is the manifest signed or otherwise authenticated? If not, what prevents a network intermediary from substituting it over HTTPS?
7. Are there multiple Miotsu products or deployment modes that could answer at the same URL?

### Authentication and authorization

8. What authentication methods are supported for a self-hosted instance: personal token, OAuth, mTLS, something else?
9. What scopes/permissions exist and how are they granted/revoked?
10. How does revocation work? Is there a server-side revoke endpoint?
11. What are the token lifetimes and refresh semantics?
12. Are there rate limits, lockouts, or audit requirements Kairo must respect?

### Issue model and operations

13. What are the stable identifiers for projects, issues, comments, and attachments? Are issue numbers numeric, strings, or composite?
14. What is the canonical issue URL shape, and can it be parsed reliably to an identifier?
15. Which read operations exist: get, list, search, comments, relations, children, activity, attachments?
16. Which write operations exist: comment create/edit/delete, state transition, assignee, priority, labels, create, link attach?
17. What are the pagination model, cursor stability, page limits, and total-count semantics?
18. What are the body/attachment size limits and supported content types?
19. What is the error taxonomy (code names, retryability, partial results)?
20. Are writes idempotent? Is there an idempotency key or equivalent for safe retry?
21. How are attachments and inline media authenticated and fetched? Are signed URLs used, and what are their lifetimes?
22. Is there a webhook/event model? If so, is it required for Kairo, or can Kairo poll?

### Agent and integration surfaces

23. Does Miotsu ship an MCP server? If yes, what transport, auth, and tool set? This determines whether the zero-code MCP path is available.
24. Are there official CLI tools? If yes, could they replace an in-process client?
25. Does Miotsu expose pull-request/commit link association, or is a link attachment the only mechanism?
26. Are there existing Hato or Sencho integrations whose contract should be reused rather than reinvented?
27. What does "replace Linear in daily workflows" mean operationally for the operator: task list, issue detail, comments, state moves, linking PRs, mobile triage, bots?

### Deployment and security

28. What TLS configuration is expected for self-hosted instances: public CA, private CA, self-signed?
29. Are private-network deployments common? Should Kairo allow private addresses by default for a user-entered URL?
30. What are the data-retention and audit expectations for credentials and issue content?
31. Is there a central registry planned? What does it return, and how can Kairo remain functional without it?

## 14. Recommended implementation slices

[PROPOSAL] Sequence work so each slice ends in a verifiable state. Do not start these in Task 012A-1.

### Slice 0 — Miotsu contract verification (external, no Kairo changes)

- Answer Section 13 questions with the Miotsu owners.
- Capture a real manifest sample, a read response, a write response, an error response, and an auth failure.
- Confirm the discovery path, instance ID, API base, and MCP availability.

**Gate:** signed-off contract notes; no code.

### Slice 1 — Connection, discovery, credentials

- `src/shared/miotsu`: manifest schema, instance record, error codes, identity types.
- `src/main/miotsu`: discovery fetch/validation, credential store, registry, connect/status/test/disconnect/select.
- IPC + preload + settings card.
- CLI `miotsu connect`, `miotsu status`, `miotsu disconnect` (token read from stdin, like Linear).
- Tests: manifest validation, oversize/malformed manifest, redirect/credential rules, credential round-trip, 401/403/network mapping.

**Gate:** connect/test/disconnect works against a real instance; no token leaves main; existing Linear/Jira tests unchanged.

### Slice 2 — Read-only issue access and agent skill

- Client: get issue, list, search, URL/identifier resolution, comments.
- RPC read methods and IPC read handlers.
- CLI `miotsu issue`, `miotsu list`, `miotsu search`, `miotsu comment list`.
- `skills/kairo-miotsu/SKILL.md` + `skill-guides/kairo-miotsu.md`; regenerate bundled skill sources/guides and manifest.
- Tests: mapping, pagination caps, error taxonomy, CLI request builders.

**Gate:** an agent can read a Miotsu issue via `kairo miotsu issue ... --json`; skill install verifies.

### Slice 3 — Workspace association

- Add `miotsu` to the minimum shared unions (`TaskProvider`, `WorkspaceLinkedItem`, `WorkspaceAttachment` where needed, `TaskProviderIdentity`).
- Map issue to `linkedWorkItem` + `linkedTaskSourceContext` + stable instance identity.
- Add `--current` resolution from the worktree link.
- Add the new-workspace composer/source context path.
- Decide the identifier field: reuse `number: 0` + `miotsuIdentifier`, or add a generic optional `identifier` and document the tradeoff.
- Tests: source-context match, identity cache scope, old/new host normalization.

**Gate:** creating a workspace from a Miotsu issue records the link and `kairo miotsu issue --current` resolves it.

### Slice 4 — Task-page surface (only if required for parity)

- Add a Miotsu hook chain and list/detail components following Jira's structure.
- Add provider metadata, visibility, and setup readiness.
- This is the largest UI slice; keep it isolated and reuse presentation components.

**Gate:** list/detail/refresh/create flows work with a real instance; no duplicated fetch logic outside the service.

### Slice 5 — Writes and PR association

- Comment create/edit/delete, state transition, create issue, link attach.
- Idempotency keys or read-back rules; explicit `write_unconfirmed` recovery.
- Completion flow documented in the skill: attach PR URL, one completion comment, deterministic state move.
- Tests: write retry/unconfirmed behavior, auth failure, no content-driven writes.

**Gate:** a full task cycle completes without duplicate comments or lost state.

### Slice 6 — Mobile

- Add Miotsu methods to the mobile routing/allowlist and default-scope host list.
- Add provider UI/connect flow and task mapping.
- Update mobile RPC goldens if applicable.
- Tests: older host/older phone behavior; provider unavailable states.

**Gate:** phone can list/read/comment on a Miotsu issue against a paired desktop or server.

### Slice 7 — Optional discovery registry

- Define a registry contract only after standalone discovery is stable.
- Registry results are hints; failures never delete or disable a connection.
- Cache with TTL; prefer the user's direct URL and last validated instance ID.

**Gate:** disabling the registry changes nothing about existing connections.

### Dependencies

```text
Slice 0 ──> Slice 1 ──> Slice 2 ──> Slice 3 ──> Slice 4
                                  └──> Slice 5 ──> Slice 6
Slice 1 ──> Slice 7 (optional, independent of UI)
Slice 2 ──> optional MCP configuration/docs (if Miotsu ships MCP)
```

## 15. Unresolved questions and risks

1. Task 011A merge status: PR #15 is green but unmerged. Confirm whether the prerequisite requires the merge.
2. Whether Kairo should allow HTTP for a user-entered private Miotsu instance, and what confirmation is sufficient.
3. Whether Miotsu credentials should be user-wide like Linear/Jira or profile-scoped.
4. Whether Miotsu issues have numeric identifiers or require a new generic identifier field; this affects `WorkspaceLinkedItem` and old-host compatibility.
5. Whether the task page is required for the first usable release, or whether CLI + agent skill + workspace linkage is enough for the operator's daily workflow.
6. Whether Miotsu will ship an MCP server; if yes, it may reduce the first release's scope for agent access.
7. Whether Miotsu's discovery document can be fetched without authentication; if not, the "no credential during discovery" rule needs a bootstrap method.
8. Whether a private CA is expected; Kairo currently has no per-integration CA setting.
9. Whether bots/webhook integration is in scope for "replace Linear"; today Linear bots depend on the Orca cloud connector, which is not a standalone Kairo foundation.
10. Whether the optional registry is actually planned, or only a hypothetical; do not build it speculatively.

## 16. Validation for this task

Commands and results are reported in the completion report. This task changes documentation only.

Expected checks:

- `git status` shows only `docs/kairo-integration-architecture.md`; after staging, `git diff --cached --stat` shows one added documentation file.
- `pnpm check:changed` passes for the documentation path (format/lint and applicable repository guards).
- No production code, migration, dependency, plugin contract, or Linear behavior changed.

## 17. Evidence index

Key verified facts and where they were observed:

- Closed provider union: `src/shared/work-items/task-providers.ts`.
- Separate provider implementations: `src/main/{linear,jira,github,gitlab}`.
- Linear credential lifecycle: `src/main/linear/accounts/{linear-account-client,linear-token-store,linear-credential-paths}.ts`.
- Jira self-hosted lifecycle: `src/main/jira/{client,site-identity,site-credential-store,credential-verification,authenticated-request}.ts`.
- Generic linked work item: `src/shared/worktree/types.ts`, `src/shared/workspace-attachments/*`, `src/shared/work-items/task-source-context.ts`.
- Agent prompt containment: `src/renderer/src/lib/work-items/linked-work-item-context.ts`.
- RPC permissions: `src/main/runtime/rpc/core.ts`, `src/main/runtime/rpc/callers/rpc-method-permission.ts`.
- Mobile allowlist/routing: `src/main/runtime/rpc/server/runtime-rpc-mobile-{method-routing,method-allowlist,tracker-methods}.ts`.
- Plugin reservation of `taskSources`: `docs/reference/plugin-manifest.md`, `docs/reference/plugin-authoring.md`, `src/shared/plugins/manifest/plugin-manifest.ts`.
- Plugin MCP servers: `src/shared/plugins/contributions/plugin-mcp-server-contribution.ts`, `src/main/mcp-servers/mcp-plugin-server-sync.ts`.
- MCP host lifecycle: `src/main/mcp-servers/{mcp-host-list,mcp-server-connection}.ts`, `src/main/runtime/rpc/methods/mcp-servers.ts`.
- Skill installation: `src/main/skills/bundled-skill-install/*`, `src/cli/skills/*`, `resources/skills/current-manifest.json`.
- Bounded network helpers: `src/shared/network/fetch-response-body.ts`.
- OAuth/SSRF precedent: `src/main/bots/tool-oauth/{secure-oauth-fetch,oauth-endpoint-address,bot-tool-oauth-discovery}.ts`.
- orcad Linear SDK bundling: `src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts`, `config/scripts/orcad-distribution/server-bundle/orcad-linear-sdk-package.mjs`.

## 18. Status

Assessment complete. No production behavior changed. Implementation is intentionally not started.
