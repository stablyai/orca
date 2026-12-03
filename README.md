<h1 align="center">
  <a href="https://orca.dev"><img src="resources/build/icon.png" alt="Orca" width="64" valign="middle" /></a> Orca
</h1>

<p align="center">
  <a href="https://github.com/stablyai/orca"><img src="https://img.shields.io/github/stars/stablyai/orca?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub stars" /></a>
  <a href="https://github.com/stablyai/orca/releases"><img src="docs/assets/readme-downloads.svg" alt="Total downloads across all releases" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="License: MIT" />
  <a href="https://discord.gg/fzjDKHxv8Q"><img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&logoColor=white" alt="Join the Orca Discord" /></a>
  <a href="https://x.com/orca_build"><img src="https://img.shields.io/badge/X-000000?logo=x&logoColor=white" alt="Follow Orca on X" /></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat-square" alt="Supported platforms: macOS, Windows, and Linux" />
</p>

<p align="center">
  <sub><a href="docs/readme/README.zh-CN.md">中文</a> · <a href="docs/readme/README.ja.md">日本語</a> · <a href="docs/readme/README.ko.md">한국어</a> · <a href="docs/readme/README.es.md">Español</a> · <a href="docs/readme/README.fr.md">Français</a> · <a href="docs/readme/README.pt.md">Português</a> · <a href="docs/readme/README.tr.md">Türkçe</a> · <a href="docs/readme/README.ru.md">Русский</a></sub>
</p>

<h2 align="center">Bots inside your agent IDE.</h2>

<p align="center">
  Open source. Bring your own everything: your Claude Code or Codex, your local or remote machines, your tools. Ask from Slack or your phone. When it needs you, it's one tab away.
</p>

<h3 align="center"><a href="https://orca.dev/download"><ins>Download Orca</ins></a> &nbsp;·&nbsp; <a href="https://orca.dev/bots"><ins>Explore bots →</ins></a></h3>

<p align="center">
  <img src="docs/assets/readme-hero.jpg" alt="Orca desktop app with a coordinator agent running worker agents in parallel workspaces, and the Orca mobile app in the corner" width="960" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Orca Bots

Ask a bot in Slack, Linear, or GitHub to fix a bug, and come back to a tested pull request. It runs on your own Claude Code or Codex. Open its work in Orca to review it or step in.

[Overview](https://orca.dev/bots) · [Security](https://orca.dev/docs/bots/security) · [Docs →](https://orca.dev/docs/bots)

</td>
<td width="50%">
  <a href="https://orca.dev/bots"><picture><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="A bot in Orca that fixed a checkout bug with two workers, linked the pull request, and is waiting on a question under Needs you" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Chat or Terminal

Run any agent in Chat UI or as the raw CLI, and move a conversation between the two without losing context.

[Docs →](https://orca.dev/docs/agents/native-chat)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/agents/native-chat"><picture><source srcset="docs/assets/readme-features/chat-or-terminal.webp" type="image/webp"><img src="docs/assets/readme-features/chat-or-terminal.poster.jpg" alt="The same agent conversation in Chat UI and in the terminal, side by side" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orchestrate Agents

Hand a big task to one agent. It splits the work, starts worker agents in their own workspaces, and brings their results back to you.

[Docs →](https://orca.dev/docs/cli/orchestration)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/orchestration"><picture><source srcset="docs/assets/readme-features/orchestration.webp" type="image/webp"><img src="docs/assets/readme-features/orchestration.poster.jpg" alt="A coordinator agent splitting a task between two worker agents and reporting their results" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Run Anywhere

Pair a Remote Orca Server, work on any SSH host, or give a worktree its own cloud VM. Your agents keep running when your laptop sleeps.

[Docs →](https://orca.dev/docs/ways-to-run)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/ways-to-run"><picture><source srcset="docs/assets/readme-features/remote.webp" type="image/webp"><img src="docs/assets/readme-features/remote.poster.jpg" alt="Choosing which machine a new worktree runs on, from this computer to an SSH host or a per-workspace environment" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Mobile App

Pair Orca with the mobile app to get pinged when an agent needs you, reply in chat, and keep work moving on any of your machines when you are away from your desk.

[iOS App Store](https://apps.apple.com/us/app/orca-ide/id6766130217) · [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [Android APK](https://orca.dev/download/android) · [Docs →](https://orca.dev/docs/mobile)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/mobile"><picture><source srcset="docs/assets/readme-features/mobile-companion.webp" type="image/webp"><img src="docs/assets/readme-features/mobile-companion.poster.jpg" alt="The Orca mobile app getting a notification that Claude needs input, opening the session, and replying so the agent opens the PR" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Review AI Output

Review diffs, leave notes on exact changed lines, and send focused feedback back to an agent.

[Docs →](https://orca.dev/docs/review/annotate-ai-diff)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/annotate-ai-diff"><picture><source srcset="docs/assets/readme-features/annotate-ai-diffs.webp" type="image/webp"><img src="docs/assets/readme-features/annotate-ai-diffs.poster.jpg" alt="A note on a changed diff line sent back to the agent" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Git Integration

Draft commit messages and pull requests from the diff, then send failing checks or PR review comments back to an agent to fix.

[Docs →](https://orca.dev/docs/review/commit-push)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/commit-push"><picture><source srcset="docs/assets/readme-features/git-integration.webp" type="image/webp"><img src="docs/assets/readme-features/git-integration.poster.jpg" alt="Drafting a commit and pull request, then sending a review comment back to the agent" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Parallel Worktrees

Quickly split tasks into isolated environments, so multiple agents can work side by side without interfering with each other.

[Docs →](https://orca.dev/docs/model/worktrees)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/worktrees"><picture><source srcset="docs/assets/readme-features/parallel-worktrees.webp" type="image/webp"><img src="docs/assets/readme-features/parallel-worktrees.poster.jpg" alt="Creating a new worktree with its own agent next to other running worktrees" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Design Mode

Click any element in Orca's browser to copy its HTML, styles, and selector, then paste it into your agent's chat.

[Docs →](https://orca.dev/docs/browser/design-mode)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/browser/design-mode"><picture><source srcset="docs/assets/readme-features/design-mode.webp" type="image/webp"><img src="docs/assets/readme-features/design-mode.poster.jpg" alt="Picking a button in Orca's browser and sending it to the agent's chat" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GitHub &amp; Linear, Native

See your GitHub and Linear tasks in one place, and start a workspace for each when you're ready to build.

[Docs →](https://orca.dev/docs/review/linear)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/linear"><picture><source srcset="docs/assets/readme-features/github-linear-tasks.webp" type="image/webp"><img src="docs/assets/readme-features/github-linear-tasks.poster.jpg" alt="GitHub and Linear issues in Orca, with a workspace started from a Linear issue" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orca CLI

Anything you can do in Orca, your agents can do too: create worktrees, start workers, drive the browser and desktop apps, and schedule automations, all from the command line.

[Docs →](https://orca.dev/docs/cli/overview)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/overview"><picture><source srcset="docs/assets/readme-features/orca-cli.webp" type="image/webp"><img src="docs/assets/readme-features/orca-cli.poster.jpg" alt="An agent running orca worktree create to start a worker in a new worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Plugins

Themes, editors, languages, and panels from the community, installed in a click.

[Browse plugins →](https://orca.dev/plugins)

</td>
<td width="50%">
  <a href="https://orca.dev/plugins"><picture><source srcset="docs/assets/readme-features/plugins.webp" type="image/webp"><img src="docs/assets/readme-features/plugins.poster.jpg" alt="Installing the Orca Midnight theme from the plugin catalog" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Split Anything

Put agents, terminals, browsers, and diffs side by side in split panes shaped to the task.

[Docs →](https://orca.dev/docs/model/tabs-panes-splits)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/tabs-panes-splits"><picture><source srcset="docs/assets/readme-features/split-anything.webp" type="image/webp"><img src="docs/assets/readme-features/split-anything.poster.jpg" alt="Dragging tabs into split panes with an agent, browser, terminal, and diff" width="100%" /></picture></a>
</td>
</tr>
</table>

**Also in the box:**

- **[Bot Schedules &amp; Triggers](https://orca.dev/docs/bots#put-it-on-a-schedule)**: run a bot every weekday at 9, or when a pull request opens, a check fails, or a webhook fires.
- **[Bot Memory in Markdown](https://orca.dev/docs/bots/security#what-you-can-review)**: a bot's soul and memory are plain Markdown files (`SOUL.md`, `MEMORY.md`) you can read and edit.
- **[Drag Files to Agents](https://orca.dev/docs/editing/file-explorer)**: drag files from the explorer, or images from your desktop, straight into an agent's prompt.
- **[Jump Anywhere](https://orca.dev/docs/model/quick-open)**: one shortcut jumps to any workspace or tab across every repo and host.
- **[Rich Previews](https://orca.dev/docs/editing/viewers)**: open images, PDFs, and Markdown right in the workspace, next to the agent that made them.
- **[Mobile Emulator](https://orca.dev/docs/cli/overview#mobile-emulator)**: run an iOS Simulator or Android emulator beside your agent, and let it tap, type, and check its own work.
- **[Dictation](https://orca.dev/docs/settings#voice)**: press a shortcut and talk. Orca types what you say into the agent's prompt or terminal.
- **[Usage &amp; Accounts](https://orca.dev/docs/agents/usage-tracking)**: see how much of your agent limits you've used and when they reset, and switch accounts without logging out.
- **[Automations](https://orca.dev/docs/cli/automations)**: schedule prompts to run on any repo: nightly dependency bumps, weekly triage, flaky-test sweeps.
- **[Computer Use](https://orca.dev/docs/cli/computer-use)**: when there's no CLI or API, agents can see and drive desktop apps and external browsers.
- **And many, many more**: we ship daily, so this list is perpetually behind. The [changelog](https://github.com/stablyai/orca/releases) is the real feature list.

---

## Supported Agents

Works with **any CLI agent** — if it runs in a terminal, it runs in Orca.

<p>
  <a href="https://docs.anthropic.com/claude/docs/claude-code"><kbd><img src="docs/assets/claude-logo.svg" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=x.ai&sz=64" alt="Grok logo" width="16" valign="middle" /> Grok</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" alt="Cursor logo" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" alt="GitHub Copilot logo" width="16" valign="middle" /> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="src/shared/agent-icons/muse.png" alt="Muse logo" width="16" valign="middle" /> Muse</kbd></a> &nbsp;
  <a href="https://deepseek-harness.github.io/deepseek-harness/"><kbd><img src="src/shared/agent-icons/dsh.png" alt="DeepSeek Harness logo" width="16" valign="middle" /> DeepSeek Harness</kbd></a> &nbsp;
  <a href="https://zcode.z.ai/en/docs"><kbd><img src="src/shared/agent-icons/zcode.png" alt="ZCode logo" width="16" valign="middle" /> ZCode</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" alt="OpenCode logo" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="https://www.google.com/s2/favicons?domain=mimo.xiaomi.com&sz=64" alt="MiMo Code logo" width="16" valign="middle" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" alt="Amp logo" width="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://openclaude.gitlawb.com/"><kbd><img src="resources/openclaude-logo.png" alt="OpenClaude logo" width="16" valign="middle" /> OpenClaude</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="https://www.google.com/s2/favicons?domain=antigravity.google&sz=64" alt="Antigravity logo" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://pi.dev"><kbd><img src="https://pi.dev/favicon.svg" alt="Pi logo" width="16" valign="middle" /> Pi</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="https://omp.sh/favicon.svg" alt="oh-my-pi logo" width="16" valign="middle" /> oh-my-pi</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/"><kbd><img src="https://www.google.com/s2/favicons?domain=nousresearch.com&sz=64" alt="Hermes Agent logo" width="16" valign="middle" /> Hermes Agent</kbd></a> &nbsp;
  <a href="https://devin.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=devin.ai&sz=64" alt="Devin logo" width="16" valign="middle" /> Devin</kbd></a> &nbsp;
  <a href="https://goose-docs.ai/docs/quickstart/"><kbd><img src="https://www.google.com/s2/favicons?domain=goose-docs.ai&sz=64" alt="Goose logo" width="16" valign="middle" /> Goose</kbd></a> &nbsp;
  <a href="https://docs.augmentcode.com/cli/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=augmentcode.com&sz=64" alt="Auggie logo" width="16" valign="middle" /> Auggie</kbd></a> &nbsp;
  <a href="https://github.com/autohandai/code-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=autohand.ai&sz=64" alt="Autohand Code logo" width="16" valign="middle" /> Autohand Code</kbd></a> &nbsp;
  <a href="https://github.com/charmbracelet/crush"><kbd><img src="https://www.google.com/s2/favicons?domain=charm.sh&sz=64" alt="Charm logo" width="16" valign="middle" /> Charm</kbd></a> &nbsp;
  <a href="https://docs.cline.bot/cline-cli/overview"><kbd><img src="https://www.google.com/s2/favicons?domain=cline.bot&sz=64" alt="Cline logo" width="16" valign="middle" /> Cline</kbd></a> &nbsp;
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuddy.ai&sz=64" alt="CodeBuddy logo" width="16" valign="middle" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.codebuff.com/docs/help/quick-start"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuff.com&sz=64" alt="Codebuff logo" width="16" valign="middle" /> Codebuff</kbd></a> &nbsp;
  <a href="https://freebuff.com"><kbd><img src="src/shared/agent-icons/freebuff.png" alt="Freebuff logo" width="16" valign="middle" /> Freebuff</kbd></a> &nbsp;
  <a href="https://commandcode.ai/docs/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=commandcode.ai&sz=64" alt="Command Code logo" width="16" valign="middle" /> Command Code</kbd></a> &nbsp;
  <a href="https://docs.continue.dev/cli/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=continue.dev&sz=64" alt="Continue logo" width="16" valign="middle" /> Continue</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="docs/assets/droid-logo.svg" alt="Droid logo" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <a href="https://kilo.ai/docs/cli"><kbd><img src="https://raw.githubusercontent.com/Kilo-Org/kilocode/main/packages/kilo-vscode/assets/icons/kilo-light.svg" alt="Kilocode logo" width="16" valign="middle" /> Kilocode</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="https://www.google.com/s2/favicons?domain=moonshot.cn&sz=64" alt="Kimi logo" width="16" valign="middle" /> Kimi</kbd></a> &nbsp;
  <a href="https://kiro.dev/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=kiro.dev&sz=64" alt="Kiro logo" width="16" valign="middle" /> Kiro</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="https://www.google.com/s2/favicons?domain=mistral.ai&sz=64" alt="Mistral Vibe logo" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="https://www.google.com/s2/favicons?domain=qwenlm.github.io&sz=64" alt="Qwen Code logo" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/"><kbd><img src="https://www.google.com/s2/favicons?domain=atlassian.com&sz=64" alt="Rovo Dev logo" width="16" valign="middle" /> Rovo Dev</kbd></a> &nbsp;
  <kbd>+ any CLI agent</kbd>
</p>

---

## Install

### Desktop — macOS, Windows, Linux

- **[Download from orca.dev](https://orca.dev/download)**
- Or grab a build directly: [macOS Apple Silicon](https://github.com/stablyai/orca/releases/latest/download/orca-macos-arm64.dmg) · [macOS Intel](https://github.com/stablyai/orca/releases/latest/download/orca-macos-x64.dmg) · [Windows (.exe)](https://github.com/stablyai/orca/releases/latest/download/orca-windows-setup.exe) · [Linux AppImage](https://github.com/stablyai/orca/releases/latest/download/orca-linux.AppImage) · [All builds](https://github.com/stablyai/orca/releases/latest)

_Or via a package manager:_

```bash
# macOS (Homebrew)
# Always use the full name; bare `orca` is an unrelated Plotly cask.
brew install --cask stablyai/orca/orca
# Upgrade an existing install
brew upgrade --cask stablyai/orca/orca
# Release candidates (conflicts with the stable cask; uninstall it first)
brew install --cask stablyai/orca/orca@rc

# Arch Linux (AUR) — or stably-orca-git to build from source
yay -S stably-orca-bin
```

### Mobile App — iOS, Android

Pair with your desktop app to monitor and steer your agents from your phone.

- **iOS:** [Download on the App Store](https://apps.apple.com/us/app/orca-ide/id6766130217)
- **Android:** [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [Download APK](https://orca.dev/download/android) · [Install guide](https://orca.dev/docs/android-apk)

### Managed orcad deployment on HW-work

The `stageOrcad()` API is install-only. It selects the release artifact, verifies the pinned Node runtime, and uploads the bundle to an isolated versioned slot without reading or changing the active profile, opening an activation transaction, or starting Orca. A staged slot or a merged pull request does not mean HW-work is ready to switch.

Before switching HW-work to the target release:

1. Confirm that the old Orca service has exited and that all work the switch could interrupt has finished. A disconnected SSH session or an empty terminal list does not prove either condition.
2. Block all external restarts, including systemd, before verifying shutdown. Keep that block in place until the switch is complete. The repeated ownership check during first activation is an extra safeguard, not a substitute for this block.
3. Complete two isolated end-to-end rehearsal runs using the current and target releases before attempting the live switch.

If any requirement is unverified, leave the running service alone.

#### Coordinate the desktop and HW-work

On a Linux or macOS controller with the repository dependencies built, run `prepare` first, then run `cutover` separately with the **same config, deployment ID, and exact version**. Preparing copies and checks the desktop package and stages the server artifact; it does not install either release. Cutover verifies the server before permitting the desktop install. This is separate from the desktop update button.

```bash
node config/scripts/release/coordinated-deployment/coordinated-deployment.mjs --help
node config/scripts/release/coordinated-deployment/coordinated-deployment.mjs prepare "$config" "$deployment_id" "$version"
node config/scripts/release/coordinated-deployment/coordinated-deployment.mjs cutover "$config" "$deployment_id" "$version"
```

Use a trusted JSON config with `version`, an absolute `stateDirectory` on a private local filesystem, and an absolute `rehearsals` JSON file path. Use one state directory for this desktop/server pair. Set `desktop.package` to the absolute path of the downloaded installer, `server.target` to the configured server identity (for example `HW-work`), and `desktop.sha256` and `server.sha256` to the lowercase SHA-256 pins from a trusted source for that version. Set `desktop.probe`, `desktop.install`, and `server.command` to objects with an absolute `program` path and an `args` array of fixed arguments. These host-specific executables are required and are not bundled. Keep the config, state, evidence, executables, and their logs under operator control; do not put credentials in arguments.

- **Desktop:** The probe takes no extra arguments and returns JSON with the running `version` and `healthy: true`. The install command receives `stagedPackagePath version sha256 expectedCurrentVersion deploymentId`. It must recheck the package and current version before installing, complete the platform-specific install and restart, and report failure with a nonzero exit.
- **Server:** The command receives `operation target deploymentId version sha256`, plus `expectedCurrentVersion` for `fenced-cutover`. All operations return JSON including `target`, `deploymentId`, `version`, and `sha256` based on verified evidence, not just the input arguments. `prepare` stages without touching the active profile or service; `revalidate` checks the actual staged bytes without changing the service. Both report `staged: true` and `currentVersion`. `fenced-cutover` must revalidate the pinned artifact and incumbent, prove work has finished, and hold the external restart block continuously from before checking shutdown through target readiness. It must refuse unsafe changes on the host itself and report `workComplete`, `oldServiceExited`, `restartBlockHeldThroughVerification`, and `healthy` as `true`, plus the observed `activeVersion`, only after success. `verify` independently reads `activeVersion` and `healthy`. Do not implement the block as an SSH session or a series of unprotected `systemctl` checks; it must survive a lost coordinator connection until the host is reconciled.
- **Rehearsals:** The evidence file must contain a JSON array of at least two real isolated runs with distinct `id` values, `isolated: true`, `passed: true`, and matching `target`, `version`, `desktopFrom`, `serverFrom`, `desktopSha256`, and `serverSha256` fields. Keep the actual run logs: the script checks the records, not whether the rehearsals really happened.

If a cutover has an uncertain outcome, leave `deployment.lock` in place. Read that deployment’s `state.json` and the adapter logs, then verify both active versions and the server’s restart block before clearing the lock or trying another deployment. The script never retries a possibly completed switch or rolls either machine back automatically.

#### Prepare a HW-work slot without starting it

On Debian-compatible Linux, use the checkout with its dependencies available, Python 3.11+ with tar extraction filters, and an existing mode-`0700` directory owned by the staging account outside `/opt/orca-ide`. Use absolute paths, a stable release version, and the archive's SHA-256 from a trusted release source.

1. Run `prepare` to copy the `.deb` and verify its SHA-256, package name, version, and architecture. Save the returned `serverSha256` as `server_sha256`; it comes from the archive, not from a previously extracted tree.
2. Run `stage-slot` using both hashes. The JSON result includes the absolute `slot` path, named `slot-<version>-<architecture>-<archive-sha256>`.
3. To check the archive alone, run `revalidate`. To check an existing slot, repeat `stage-slot` with the same arguments.

```bash
node config/scripts/release/coordinated-deployment/hw-work-package-stage.mjs prepare "$stage_dir" "$version" "$sha256" "$archive"
node config/scripts/release/coordinated-deployment/hw-work-package-stage.mjs stage-slot "$stage_dir" "$version" "$sha256" "$server_sha256"
node config/scripts/release/coordinated-deployment/hw-work-package-stage.mjs revalidate "$stage_dir" "$version" "$sha256"
```

`stage-slot` extracts only `opt/Orca` into a private temporary directory. It rejects unsafe archive members, checks both launchers and the extracted server hash, and publishes the slot and `.orca-ide-ok` together without replacing a pre-existing slot. The marker records `version`, `sha256`, and `server_sha256`. A nonzero exit is a refusal, not a usable receipt. If an existing slot fails verification, leave it alone and investigate; the helper does not repair modified slots or verify every extracted file.

This does not run package scripts or binaries, extract into the installed release tree, change `current`, talk to systemd, or implement the coordinator's cutover command. It does not prove HW-run compatibility or safe restart. Run `python3 -I config/scripts/release/coordinated-deployment/hw-work-slot-stage-test.py -v` to check the publication and refusal paths against disposable Debian packages.

#### HW-work cutover guard (not deployed)

`hw-work-drain.mjs` validates a host-side drain snapshot. The trusted workload authority must hold admission closed and report zero in-flight work for every source, including terminals, native chats, automations, orchestration workers, background jobs, and external jobs. Add any site-specific queues to the required inventory. The snapshot must match the deployment, exact incumbent process identity (boot ID, PID, and start time), and admission lease. Unknown counts, missing sources, and stale or expiring leases block the cutover. The validator does not close admission itself.

`hw-work-workload-gate.sh` provides host-side admission and drain for **enrolled foreground jobs** on Linux. Start each enrolled job with `bash hw-work-workload-gate.sh run /absolute/private-root -- /absolute/job [args...]`, using the same supervisor-owned mode-0700 state directory for every job. `bash hw-work-workload-gate.sh drain /absolute/private-root 60` closes admission persistently and waits up to 60 seconds for the shared job leases to clear. It leaves admission closed even on timeout. Never remove or replace `workloads.lock`; clear `admission-closed` only during explicit recovery, after reconciling the incumbent and candidate. Jobs must not detach, delegate work that outlives the lease, or inherit the lock into unrelated long-lived processes. This gate cannot account for jobs already running outside it, so its receipt is **not** a complete drain snapshot for HW-work 1.4.274.

`hw-work-block-starts.conf` is a systemd drop-in template for `orca-worker.service`, `orca-worker.socket`, `orca-ide-update.service`, and `orca-ide-update.timer`. Once loaded, it skips new starts while the persistent `/etc/orca-cutover/block-starts` marker exists. It does not stop active units, cancel already queued jobs, prevent socket requests on a socket that is already listening, or stop programs launched outside systemd.

On Linux with Python 3 and systemd tools, run `python3 config/scripts/release/coordinated-deployment/hw-work-socket-fixture.py` to rehearse descriptor handoff. The `fixture-candidate` gate requires closed admission, no enrolled jobs, a restart marker, and one systemd activation descriptor. The fixture uses `systemd-socket-activate` and temporary Unix sockets, then checks that a client can reach readiness on the inherited descriptor while the normal-start condition still fails. It does not load systemd units or run Orca. HW-work’s service socket is the separate HW-run Unix listener; Orca opens its own TCP listener. The fixture does not prove that the Orca candidate can take over the HW-run protocol or its live socket.

For Orca’s separate TCP endpoint, Linux headless candidates can use `--systemd-socket --bind <IPv4> --port <nonzero-port>`. The dedicated socket uses `Accept=no`, `FileDescriptorName=orca-websocket`, and a `ListenStream` matching the explicit bind and port. Run packaged `orcad-server.js` with its pinned Node directly (or through a wrapper that uses `exec` and preserves fd 3); `orca serve` and the compatibility launcher are not activation entry points. A missing or mismatched descriptor fails startup without binding another port. Never use the HW-run Unix socket for this option.

Build with `pnpm build:mobile-web` and `pnpm build:orcad`, then run `python3 config/scripts/release/coordinated-deployment/hw-work-orcad-socket-fixture.py out/orcad`. The fixture passes a real loopback TCP descriptor to packaged Orca through the isolated drain gate, verifies HTTP and WebSocket responses while normal-start conditions are blocked, and checks clean shutdown and refusal of mismatched descriptors. It does not load live units or authorize cutover.

Do not install these drop-ins on HW-work as a standalone deployment procedure. The host-side cutover still needs an authoritative drain provider and a verified operation that holds the marker, reconciles existing jobs and listeners, proves the incumbent has exited, and starts and verifies the candidate without reopening normal starts. Rehearse that full sequence before enabling it.

#### Desktop updater pilot (not deployed)

A packaged Orca desktop with a native updater can opt in through the persistent launch environment variable `ORCA_HW_WORK_UPDATE_PROGRAM`. Its value must be the absolute path to a trusted executable. The sample `config/scripts/release/coordinated-deployment/hw-work-desktop-ssh.sh` uses the fixed `orca-hw-work-update` SSH alias on macOS and Linux; provision a pinned host key and a dedicated key restricted to the server adapter as its forced command, with forwarding and PTY disabled. Use one desktop updater per host adapter. Do not enable this on a production desktop until the host driver and both native installs have been rehearsed.

The launcher accepts `supports|prepare HW-work deploymentId version` or `activate|verify HW-work deploymentId version sha256 expectedServerVersion`. `supports` returns those three identifiers and an explicit `available` boolean without staging. Orca tries the newest desktop-ready stable candidates first, within the updater's release-readiness window. If a manual check finds no newer shared candidate, it can align HW-work to the installed desktop version without running a desktop installer. The other operations return `sha256`, observed `activeVersion`, and `healthy: true` in addition to the identifiers. `prepare` also returns `staged: true`. `verify` is read-only. `prepared: true` means the same transaction has not entered cutover and may safely be submitted with its original ID. `unchanged: true` means it definitively ended without changing releases and cannot still take effect.

The Linux forced-command adapter `config/scripts/release/coordinated-deployment/hw-work-desktop-adapter.py` journals cutover intent in `/var/lib/orca-hw-work-desktop-update` (mode `0700`, owned by the update account, with a pre-created `lock` file that must never be replaced). It translates to the fenced server command described above, at `/usr/local/libexec/orca-hw-work-fenced-deployment`, and adds a read-only `resolve target deploymentId version` operation. `resolve` must report the trusted digest for a permitted exact release, or the matching identifiers and `available: false` if definitively unavailable. The production driver that can prove the complete HW-work admission and restart fence is **not bundled or deployed**; the installed staging-only updater is not that driver.

For the button adapter, `verify` must report the version, readiness and `process` identity (`bootId`, `pid`, and `/proc/<pid>/stat` `startTicks`) of the actual RPC runtime, not the systemd launcher. The adapter checks these claims against the sibling `hw-work-worker-probe.py`. Install both files in a root-owned directory tree that is not writable by other accounts. The probe checks the running release path, systemd invocation, Unix socket peer and local `orca status --json` response. On HW-work, an operator can run `python3 -I config/scripts/release/coordinated-deployment/hw-work-desktop-adapter.py --probe-worker` from a trusted checkout without a driver or transaction; it does not restart the service or prove the workload drain.

The adapter also requires the live HW-run Unix socket to return its protocol challenge without sending a job. Run diagnostics with access to that socket. Candidate negotiation only advertises already-staged releases whose root-owned `.orca-ide-ok` marker binds the exact archive digest (`sha256`) and the server entry-point digest (`server_sha256`). The trusted stager must derive both from the same verified archive; do not compute the latter from an existing release tree. The adapter compares the entry-point digest with the installed bundle and checks for the HW-run listener hooks. Old markers cannot authorize a candidate: the active `1.4.274` bundle has a local HW-run modification absent from its official archive.

This is a rejection screen, not proof of compatibility or readiness; the driver must verify the exact candidate on an isolated HW-run listener before cutover. The installed `1.4.285` and `1.4.286` packages served Orca HTTP but did not answer on the inherited HW-run socket, unlike the locally modified `1.4.274`. The operator fixture `hw-work-hw-run-fixture.py` repeats this check without loading systemd units or using the live profile.

The adapter passes the original runtime identity as a final JSON argument to `fenced-cutover`; the driver must match it again under the fence before stopping anything. The driver must confirm that both the old launcher and its runtime have exited. The driver and adapter must observe the same Linux boot, PID and clock namespaces.

After the driver has drained all affected work, confirmed incumbent exit and verified candidate readiness, it must durably record `restartProof` before reporting success. Both `fenced-cutover` and recovery `verify` must return that proof for the exact `deploymentId`: `incumbent` and `candidate` identities, a unique `fenceId` UUID, `workComplete: true`, `restartBlockHeldThroughVerification: true`, and the ordered `CLOCK_BOOTTIME` nanosecond timestamps `fenceAcquiredNs`, `drainedNs`, `stopRequestedNs`, `incumbentExitedNs`, `candidateReadyNs`, and `fenceVerifiedNs`. The driver must hold the same fence continuously through readiness and record real observations; timestamps alone do not prove that the fence was held. The adapter also checks that the original process is gone and that the health probe reports the same live candidate. Unstructured or stale receipts cannot authorize the desktop install.

Orca keeps its pending version in `hw-work-update.json` in the desktop profile. A missing or ambiguous receipt blocks the local installer; after relaunch, Orca checks both versions before clearing the journal or offers the original target again. Do not delete the journal as a retry mechanism. Externally managed desktop packages retain their manual install path and do not trigger server activation. Run `python3 -I config/scripts/release/coordinated-deployment/hw-work-desktop-adapter-test.py -v` to exercise actual disposable process restarts, independent health probes, and refusal after an interrupted or ambiguous cutover. The test simulates the fence owner; it does not prove the production fence or terminal preservation.

---

## Community &amp; Support

- **Discord:** Join the community on **[Discord](https://discord.gg/fzjDKHxv8Q)**.
- **Twitter / X:** Follow **[@orca_build](https://x.com/orca_build)** for updates and announcements.
- **WeChat:** Scan to join Orca community WeChat Group 21.

  <img src="docs/assets/wechat-qr.jpg" alt="WeChat QR code for Orca community Group 21" width="160" />

- **Feedback &amp; Ideas:** We ship fast. Missing something? [Request a new feature](https://github.com/stablyai/orca/issues).
- **Privacy:** See the [privacy &amp; telemetry docs](https://orca.dev/docs/telemetry) for what anonymous usage data Orca collects and how to opt out.
- **Show Support:** [Star](https://github.com/stablyai/orca) this repo to follow along with our daily ships.

---

## Developing

Want to contribute or run locally? See our [CONTRIBUTING.md](.github/CONTRIBUTING.md) guide.

<a href="https://github.com/stablyai/orca/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=stablyai/orca&max=500&columns=30" alt="Orca contributors" />
</a>

<p align="center">
  <img src="docs/assets/star-history.png" alt="GitHub star history chart for stablyai/orca" width="880" />
</p>

## Signed Builds

Windows code signing sponsored/provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## License

Orca is free and open source under the [MIT License](LICENSE).
