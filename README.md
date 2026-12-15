<h1 align="center">
  <a href="https://github.com/brandonhsz/Topoductor"><img src="resources/build/icon.png" alt="Topo" width="64" valign="middle" /></a> Topo
</h1>

<p align="center">
  <a href="https://github.com/brandonhsz/Topoductor"><img src="https://img.shields.io/github/stars/brandonhsz/Topoductor?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub stars" /></a>
  <a href="https://github.com/brandonhsz/Topoductor/releases"><img src="docs/assets/readme-downloads.svg" alt="Total downloads across all releases" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="License: MIT" />
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat-square" alt="Supported platforms: macOS, Windows, and Linux" />
</p>

<p align="center">
  <sub><a href="docs/readme/README.zh-CN.md">中文</a> · <a href="docs/readme/README.ja.md">日本語</a> · <a href="docs/readme/README.ko.md">한국어</a> · <a href="docs/readme/README.es.md">Español</a> · <a href="docs/readme/README.fr.md">Français</a> · <a href="docs/readme/README.pt.md">Português</a> · <a href="docs/readme/README.tr.md">Türkçe</a> · <a href="docs/readme/README.ru.md">Русский</a> · <a href="docs/readme/README.uk.md">Українська</a></sub>
</p>

<h2 align="center">Bots inside your agent IDE.</h2>

<p align="center">
  Open source. Bring your own everything: your Claude Code or Codex, your local or remote machines, your tools. Ask from Slack or your phone. When it needs you, it's one tab away.
</p>

<h3 align="center"><a href="https://github.com/brandonhsz/Topoductor/releases/latest"><ins>Download Topo</ins></a> &nbsp;·&nbsp; <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/index.mdx"><ins>Explore bots →</ins></a></h3>

<p align="center">
  <img src="docs/assets/readme-hero.jpg" alt="Topo desktop app with a coordinator agent running worker agents in parallel workspaces, and the Topo mobile app in the corner" width="960" />
</p>

## Features

<table>
<tr>
<td width="50%" valign="middle">

### Topo Bots

Ask a bot in Slack, Linear, or GitHub to fix a bug, and come back to a tested pull request. It runs on your own Claude Code or Codex. Open its work in Topo to review it or step in.

[Overview](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/index.mdx) · [Security](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/security.mdx) · [Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/index.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/index.mdx"><picture><source srcset="docs/assets/readme-features/bots.webp" type="image/webp"><img src="docs/assets/readme-features/bots.poster.jpg" alt="A bot in Topo that fixed a checkout bug with two workers, linked the pull request, and is waiting on a question under Needs you" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Chat or Terminal

Run any agent in Chat UI or as the raw CLI, and move a conversation between the two without losing context.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/agents/native-chat.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/agents/native-chat.mdx"><picture><source srcset="docs/assets/readme-features/chat-or-terminal.webp" type="image/webp"><img src="docs/assets/readme-features/chat-or-terminal.poster.jpg" alt="The same agent conversation in Chat UI and in the terminal, side by side" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orchestrate Agents

Hand a big task to one agent. It splits the work, starts worker agents in their own workspaces, and brings their results back to you.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/orchestration.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/orchestration.mdx"><picture><source srcset="docs/assets/readme-features/orchestration.webp" type="image/webp"><img src="docs/assets/readme-features/orchestration.poster.jpg" alt="A coordinator agent splitting a task between two worker agents and reporting their results" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Run Anywhere

Pair a Remote Topo Server, work on any SSH host, or give a worktree its own cloud VM. Your agents keep running when your laptop sleeps.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/ways-to-run.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/ways-to-run.mdx"><picture><source srcset="docs/assets/readme-features/remote.webp" type="image/webp"><img src="docs/assets/readme-features/remote.poster.jpg" alt="Choosing which machine a new worktree runs on, from this computer to an SSH host or a per-workspace environment" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Mobile App

Pair Topo with the mobile app to get pinged when an agent needs you, reply in chat, and keep work moving on any of your machines when you are away from your desk.

[iOS App Store](https://apps.apple.com/us/app/topo-ide/id6766130217) · [Google Play](https://play.google.com/store/apps/details?id=dev.topo.app) · [Android APK 0.0.75](https://github.com/brandonhsz/Topoductor/releases/download/android-v0.0.75/app-release.apk) · [Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/mobile.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/mobile.mdx"><picture><source srcset="docs/assets/readme-features/mobile-companion.webp" type="image/webp"><img src="docs/assets/readme-features/mobile-companion.poster.jpg" alt="The Topo mobile app getting a notification that Claude needs input, opening the session, and replying so the agent opens the PR" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Review AI Output

Review diffs, leave notes on exact changed lines, and send focused feedback back to an agent.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/annotate-ai-diff.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/annotate-ai-diff.mdx"><picture><source srcset="docs/assets/readme-features/annotate-ai-diffs.webp" type="image/webp"><img src="docs/assets/readme-features/annotate-ai-diffs.poster.jpg" alt="A note on a changed diff line sent back to the agent" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Git Integration

Draft commit messages and pull requests from the diff, then send failing checks or PR review comments back to an agent to fix.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/commit-push.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/commit-push.mdx"><picture><source srcset="docs/assets/readme-features/git-integration.webp" type="image/webp"><img src="docs/assets/readme-features/git-integration.poster.jpg" alt="Drafting a commit and pull request, then sending a review comment back to the agent" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Parallel Worktrees

Quickly split tasks into isolated environments, so multiple agents can work side by side without interfering with each other.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/model/worktrees.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/model/worktrees.mdx"><picture><source srcset="docs/assets/readme-features/parallel-worktrees.webp" type="image/webp"><img src="docs/assets/readme-features/parallel-worktrees.poster.jpg" alt="Creating a new worktree with its own agent next to other running worktrees" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Design Mode

Click any element in Topo's browser to copy its HTML, styles, and selector, then paste it into your agent's chat.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/browser/design-mode.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/browser/design-mode.mdx"><picture><source srcset="docs/assets/readme-features/design-mode.webp" type="image/webp"><img src="docs/assets/readme-features/design-mode.poster.jpg" alt="Picking a button in Topo's browser and sending it to the agent's chat" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GitHub &amp; Linear, Native

See your GitHub and Linear tasks in one place, and start a workspace for each when you're ready to build.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/linear.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/review/linear.mdx"><picture><source srcset="docs/assets/readme-features/github-linear-tasks.webp" type="image/webp"><img src="docs/assets/readme-features/github-linear-tasks.poster.jpg" alt="GitHub and Linear issues in Topo, with a workspace started from a Linear issue" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Topo CLI

Anything you can do in Topo, your agents can do too: create worktrees, start workers, drive the browser and desktop apps, and schedule automations, all from the command line.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/overview.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/overview.mdx"><picture><source srcset="docs/assets/readme-features/topo-cli.webp" type="image/webp"><img src="docs/assets/readme-features/topo-cli.poster.jpg" alt="An agent running topo worktree create to start a worker in a new worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Plugins

Themes, editors, languages, and panels you install from a local folder or a Git repository.

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/settings.mdx"><picture><source srcset="docs/assets/readme-features/plugins.webp" type="image/webp"><img src="docs/assets/readme-features/plugins.poster.jpg" alt="Installing the Topo Midnight theme from the plugin catalog" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Split Anything

Put agents, terminals, browsers, and diffs side by side in split panes shaped to the task.

[Docs →](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/model/tabs-panes-splits.mdx)

</td>
<td width="50%">
  <a href="https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/model/tabs-panes-splits.mdx"><picture><source srcset="docs/assets/readme-features/split-anything.webp" type="image/webp"><img src="docs/assets/readme-features/split-anything.poster.jpg" alt="Dragging tabs into split panes with an agent, browser, terminal, and diff" width="100%" /></picture></a>
</td>
</tr>
</table>

**Also in the box:**

- **[Bot Schedules &amp; Triggers](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/index.mdx#put-it-on-a-schedule)**: run a bot every weekday at 9, or when a pull request opens, a check fails, or a webhook fires.
- **[Bot Memory in Markdown](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/bots/security.mdx#what-you-can-review)**: a bot's soul and memory are plain Markdown files (`SOUL.md`, `MEMORY.md`) you can read and edit.
- **[Drag Files to Agents](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/editing/file-explorer.mdx)**: drag files from the explorer, or images from your desktop, straight into an agent's prompt.
- **[Jump Anywhere](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/model/quick-open.mdx)**: one shortcut jumps to any workspace or tab across every repo and host.
- **[Rich Previews](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/editing/viewers.mdx)**: open images, PDFs, and Markdown right in the workspace, next to the agent that made them.
- **[Mobile Emulator](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/overview.mdx#mobile-emulator)**: run an iOS Simulator or Android emulator beside your agent, and let it tap, type, and check its own work.
- **[Dictation](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/settings.mdx#voice)**: press a shortcut and talk. Topo types what you say into the agent's prompt or terminal.
- **[Usage &amp; Accounts](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/agents/usage-tracking.mdx)**: see how much of your agent limits you've used and when they reset, and switch accounts without logging out.
- **[Automations](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/automations.mdx)**: schedule prompts to run on any repo: nightly dependency bumps, weekly triage, flaky-test sweeps.
- **[Computer Use](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/cli/computer-use.mdx)**: when there's no CLI or API, agents can see and drive desktop apps and external browsers.
- **And many, many more**: we ship daily, so this list is perpetually behind. The [changelog](https://github.com/brandonhsz/Topoductor/releases) is the real feature list.

---

## Supported Agents

Works with **any CLI agent** — if it runs in a terminal, it runs in Topo.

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

- **[Download Topo](https://github.com/brandonhsz/Topoductor/releases/latest)**
- Or grab a build directly: [macOS Apple Silicon](https://github.com/brandonhsz/Topoductor/releases/latest/download/topo-macos-arm64.dmg) · [macOS Intel](https://github.com/brandonhsz/Topoductor/releases/latest/download/topo-macos-x64.dmg) · [Windows (.exe)](https://github.com/brandonhsz/Topoductor/releases/latest/download/topo-windows-setup.exe) · [Linux AppImage](https://github.com/brandonhsz/Topoductor/releases/latest/download/topo-linux.AppImage) · [All builds](https://github.com/brandonhsz/Topoductor/releases/latest)

_Or via a package manager:_

```bash
# macOS (Homebrew)
# Always use the full name; bare `orca` is an unrelated Plotly cask.
brew install --cask brandonhsz/Topoductor/topo
# Upgrade an existing install
brew upgrade --cask brandonhsz/Topoductor/topo
# Release candidates (conflicts with the stable cask; uninstall it first)
brew install --cask brandonhsz/Topoductor/topo@rc

# Arch Linux (AUR) — or topo-git to build from source
yay -S topo-bin
```

### Mobile App — iOS, Android

Pair with your desktop app to monitor and steer your agents from your phone.

- **iOS:** [Download on the App Store](https://apps.apple.com/us/app/topo-ide/id6766130217)
- **Android:** [Google Play](https://play.google.com/store/apps/details?id=dev.topo.app) · [Download APK 0.0.75](https://github.com/brandonhsz/Topoductor/releases/download/android-v0.0.75/app-release.apk) · [Install guide](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/android-apk.mdx)

---

## Community &amp; Support

<<<<<<< HEAD
- **Feedback &amp; Ideas:** We ship fast. Missing something? [Request a new feature](https://github.com/brandonhsz/Topoductor/issues).
- **Privacy:** See the [privacy &amp; telemetry docs](https://github.com/brandonhsz/Topoductor/blob/main/docs/site/content/docs/telemetry.mdx) for what anonymous usage data Topo collects and how to opt out.
- **Show Support:** [Star](https://github.com/brandonhsz/Topoductor) this repo to follow along with our daily ships.
=======
- **Discord:** Join the community on **[Discord](https://discord.gg/fzjDKHxv8Q)**.
- **Twitter / X:** Follow **[@orca_build](https://x.com/orca_build)** for updates and announcements.
- **WeChat:** Scan to join Orca community WeChat Group 28.

  <img src="docs/assets/wechat-qr.png" alt="WeChat QR code for Orca community Group 28" width="160" />

- **Feedback &amp; Ideas:** We ship fast. Missing something? [Request a new feature](https://github.com/stablyai/orca/issues).
- **Privacy:** See the [privacy &amp; telemetry docs](https://orca.dev/docs/telemetry) for what anonymous usage data Orca collects and how to opt out.
- **Show Support:** [Star](https://github.com/stablyai/orca) this repo to follow along with our daily ships.
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

---

## Developing

Want to contribute or run locally? See our [CONTRIBUTING.md](.github/CONTRIBUTING.md) guide.

<a href="https://github.com/brandonhsz/Topoductor/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=brandonhsz/Topoductor&max=500&columns=30" alt="Topo contributors" />
</a>

<p align="center">
  <img src="docs/assets/star-history.png" alt="GitHub star history chart for brandonhsz/Topoductor" width="880" />
</p>

## Signed Builds

Windows code signing sponsored/provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## License

Topo is free and open source under the [MIT License](LICENSE).
