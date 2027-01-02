<h1 align="center">
  <a href="https://orca.dev"><img src="../../resources/build/icon.png" alt="Orca" width="64" valign="middle" /></a> Orca
</h1>

<p align="center">
  <a href="https://github.com/stablyai/orca"><img src="https://img.shields.io/github/stars/stablyai/orca?style=flat&amp;label=%E2%98%85&amp;color=08C" alt="GitHub 스타" /></a>
  <a href="https://github.com/stablyai/orca/releases"><img src="../assets/readme-downloads.svg" alt="전체 릴리스 누적 다운로드 수" /></a>
  <img src="https://img.shields.io/badge/license-MIT-08C?style=flat" alt="라이선스: MIT" />
  <a href="https://discord.gg/fzjDKHxv8Q"><img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&logoColor=white" alt="Orca Discord 참여" /></a>
  <a href="https://x.com/orca_build"><img src="https://img.shields.io/badge/X-000000?logo=x&logoColor=white" alt="X에서 Orca 팔로우" /></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-4493F8?style=flat-square" alt="지원 플랫폼: macOS, Windows, Linux" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">ADE 안에서 일하는 봇</h2>

<p align="center">
  오픈 소스. Claude Code나 Codex, 로컬 또는 원격 머신, 쓰던 도구까지 모두 직접 가져오세요. Slack이나 휴대폰에서 요청하고, 확인이 필요할 땐 탭 하나만 열면 됩니다.
</p>

<h3 align="center"><a href="https://orca.dev/download"><ins>Orca 다운로드</ins></a> &nbsp;·&nbsp; <a href="https://orca.dev/bots"><ins>봇 살펴보기 →</ins></a></h3>

<p align="center">
  <img src="../assets/readme-hero.jpg" alt="봇, 에이전트 채팅, diff와 변경된 파일이 보이는 Orca 데스크톱 앱과 그 앞에서 같은 수정을 봇 채팅으로 보여 주는 Orca 모바일 앱" width="960" />
</p>

## 기능

<table>
<tr>
<td width="50%" valign="middle">

### Orca Bots

Slack, Linear, GitHub에서 봇에게 버그 수정을 맡기면, 돌아왔을 때 테스트를 마친 PR이 기다리고 있습니다. 봇은 여러분의 Claude Code나 Codex로 실행됩니다. Orca에서 작업을 열어 리뷰하거나 직접 개입하세요.

[개요](https://orca.dev/bots) · [보안](https://orca.dev/docs/bots/security) · [문서 →](https://orca.dev/docs/bots)

</td>
<td width="50%">
  <a href="https://orca.dev/bots"><picture><source srcset="../assets/readme-features/bots.webp" type="image/webp"><img src="../assets/readme-features/bots.poster.jpg" alt="두 워커로 결제 버그를 고치고 PR을 연결한 뒤 질문에 대한 여러분의 답을 기다리는 Orca의 봇" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 채팅 또는 터미널

어떤 에이전트든 채팅 UI에서 실행하거나 터미널에서 CLI로 직접 실행할 수 있습니다. 채팅 UI와 터미널 사이에서 대화를 옮겨도 맥락이 유지됩니다.

[문서 →](https://orca.dev/docs/agents/native-chat)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/agents/native-chat"><picture><source srcset="../assets/readme-features/chat-or-terminal.webp" type="image/webp"><img src="../assets/readme-features/chat-or-terminal.poster.jpg" alt="같은 에이전트 대화를 채팅 UI와 터미널에 나란히 표시한 화면" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 에이전트 오케스트레이션

큰 작업을 에이전트 하나에 맡기세요. 에이전트가 작업을 나누고 워커 에이전트를 각각 별도의 워크스페이스에서 실행한 뒤, 결과를 모아 알려 줍니다.

[문서 →](https://orca.dev/docs/cli/orchestration)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/orchestration"><picture><source srcset="../assets/readme-features/orchestration.webp" type="image/webp"><img src="../assets/readme-features/orchestration.poster.jpg" alt="코디네이터 에이전트가 두 워커 에이전트에게 작업을 나눠 맡기고 결과를 보고하는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 어디서나 실행

원격 Orca 서버를 페어링하거나, 원하는 SSH 호스트에서 작업하거나, 워크트리마다 전용 클라우드 VM을 사용하세요. 노트북이 절전 모드에 들어가도 에이전트는 계속 실행됩니다.

[문서 →](https://orca.dev/docs/ways-to-run)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/ways-to-run"><picture><source srcset="../assets/readme-features/remote.webp" type="image/webp"><img src="../assets/readme-features/remote.poster.jpg" alt="새 워크트리를 실행할 머신을 이 컴퓨터, SSH 호스트, 워크스페이스별 환경 중에서 고르는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 모바일 앱

Orca를 모바일 앱과 페어링하면 에이전트에 사용자 확인이 필요할 때 알림을 받고 채팅으로 답할 수 있습니다. 자리를 비워도 어느 컴퓨터에서 하던 작업이든 휴대폰으로 이어 갈 수 있습니다.

[iOS App Store](https://apps.apple.com/us/app/orca-ide/id6766130217) · [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [Android APK](https://orca.dev/download/android) · [문서 →](https://orca.dev/docs/mobile)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/mobile"><picture><source srcset="../assets/readme-features/mobile-companion.webp" type="image/webp"><img src="../assets/readme-features/mobile-companion.poster.jpg" alt="Claude가 입력을 기다린다는 알림을 받은 Orca 모바일 앱에서 세션을 열고 답장해 에이전트가 PR을 여는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### AI 결과물 리뷰

diff를 리뷰하고, 변경된 줄에 직접 메모를 남겨 에이전트에게 해당 변경에 대한 구체적인 피드백을 보내세요.

[문서 →](https://orca.dev/docs/review/annotate-ai-diff)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/annotate-ai-diff"><picture><source srcset="../assets/readme-features/annotate-ai-diffs.webp" type="image/webp"><img src="../assets/readme-features/annotate-ai-diffs.poster.jpg" alt="diff에서 바뀐 줄에 남긴 메모를 에이전트에게 보내는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Git 통합

diff를 바탕으로 커밋 메시지와 PR 초안을 만들고, 실패한 체크나 PR 리뷰 댓글을 에이전트에게 보내 고치게 하세요.

[문서 →](https://orca.dev/docs/review/commit-push)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/commit-push"><picture><source srcset="../assets/readme-features/git-integration.webp" type="image/webp"><img src="../assets/readme-features/git-integration.poster.jpg" alt="커밋 메시지 초안과 PR 초안을 작성한 뒤 리뷰 댓글을 에이전트에게 보내는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 병렬 워크트리

작업을 빠르게 나눠 격리된 환경에 배정하면 여러 에이전트가 서로 방해하지 않고 동시에 작업할 수 있습니다.

[문서 →](https://orca.dev/docs/model/worktrees)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/worktrees"><picture><source srcset="../assets/readme-features/parallel-worktrees.webp" type="image/webp"><img src="../assets/readme-features/parallel-worktrees.poster.jpg" alt="실행 중인 다른 워크트리 옆에 전용 에이전트가 있는 새 워크트리를 만드는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 디자인 모드

Orca 브라우저에서 원하는 요소를 클릭해 HTML, 스타일, 선택자를 복사하고 에이전트 채팅에 붙여 넣으세요.

[문서 →](https://orca.dev/docs/browser/design-mode)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/browser/design-mode"><picture><source srcset="../assets/readme-features/design-mode.webp" type="image/webp"><img src="../assets/readme-features/design-mode.poster.jpg" alt="Orca 브라우저에서 버튼을 골라 에이전트 채팅으로 보내는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### GitHub, Linear, Jira 기본 지원

GitHub, Linear, Jira 작업을 한곳에서 확인하고, 구현할 준비가 되면 각 작업에서 워크스페이스를 만드세요.

[Linear 문서 →](https://orca.dev/docs/review/linear) · [Jira 문서 →](https://orca.dev/docs/review/jira)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/review/linear"><picture><source srcset="../assets/readme-features/github-linear-tasks.webp" type="image/webp"><img src="../assets/readme-features/github-linear-tasks.poster.jpg" alt="Orca에 표시된 GitHub 및 Linear 이슈와 Linear 이슈에서 시작한 워크스페이스" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orca CLI

Orca에서 할 수 있는 일은 에이전트도 모두 할 수 있습니다. 워크트리를 만들고, 워커를 시작하고, 브라우저와 데스크톱 앱을 조작하고, 자동화를 예약하는 일까지 모두 명령줄에서 할 수 있습니다.

[문서 →](https://orca.dev/docs/cli/overview)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/cli/overview"><picture><source srcset="../assets/readme-features/orca-cli.webp" type="image/webp"><img src="../assets/readme-features/orca-cli.poster.jpg" alt="에이전트가 orca worktree create를 실행해 새 워크트리에서 워커를 시작하는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 플러그인

커뮤니티가 만든 테마, 에디터, 언어, 패널을 클릭 한 번으로 설치하세요.

[플러그인 둘러보기 →](https://orca.dev/plugins)

</td>
<td width="50%">
  <a href="https://orca.dev/plugins"><picture><source srcset="../assets/readme-features/plugins.webp" type="image/webp"><img src="../assets/readme-features/plugins.poster.jpg" alt="플러그인 카탈로그에서 Orca Midnight 테마를 설치하는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 무엇이든 분할

에이전트, 터미널, 브라우저, diff를 작업에 맞게 나눈 창에 나란히 배치하세요.

[문서 →](https://orca.dev/docs/model/tabs-panes-splits)

</td>
<td width="50%">
  <a href="https://orca.dev/docs/model/tabs-panes-splits"><picture><source srcset="../assets/readme-features/split-anything.webp" type="image/webp"><img src="../assets/readme-features/split-anything.poster.jpg" alt="탭을 끌어 에이전트, 브라우저, 터미널, diff를 분할 창에 배치하는 모습" width="100%" /></picture></a>
</td>
</tr>
</table>

**그 밖에 기본으로 제공되는 기능:**

- **[봇 일정 및 트리거](https://orca.dev/docs/bots#put-it-on-a-schedule)**: 평일마다 9시에, 또는 PR이 열리거나 체크가 실패하거나 webhook이 호출될 때 봇을 실행하세요.
- **[Markdown으로 된 봇 메모리](https://orca.dev/docs/bots/security#what-you-can-review)**: 봇의 소울과 메모리는 직접 읽고 편집할 수 있는 일반 Markdown 파일(`SOUL.md`, `MEMORY.md`)입니다.
- **[파일을 에이전트로 드래그](https://orca.dev/docs/editing/file-explorer)**: 파일 탐색기의 파일이나 데스크톱의 이미지를 에이전트 프롬프트로 바로 끌어다 놓으세요.
- **[어디로든 이동](https://orca.dev/docs/model/quick-open)**: 단축키 하나로 모든 저장소와 호스트의 워크스페이스와 탭으로 이동하세요.
- **[다양한 파일 미리보기](https://orca.dev/docs/editing/viewers)**: 이미지, PDF, Markdown을 해당 파일을 만든 에이전트와 같은 워크스페이스에서 나란히 열어 보세요.
- **[모바일 에뮬레이터](https://orca.dev/docs/cli/overview#mobile-emulator)**: iOS 시뮬레이터나 Android 에뮬레이터를 에이전트 옆에서 실행하고, 에이전트가 직접 탭하고 입력하며 자신의 작업을 확인하게 하세요.
- **[받아쓰기](https://orca.dev/docs/settings#voice)**: 단축키를 누르고 말하세요. Orca가 말한 내용을 에이전트 프롬프트나 터미널에 입력합니다.
- **[사용량 및 계정](https://orca.dev/docs/agents/usage-tracking)**: 에이전트 사용 한도를 얼마나 썼고 언제 초기화되는지 확인하고, 로그아웃하지 않고 계정을 전환하세요.
- **[자동화](https://orca.dev/docs/cli/automations)**: 어떤 저장소에서든 프롬프트를 예약 실행하세요. 매일 밤 의존성 업데이트, 매주 이슈 분류, 불안정한 테스트 점검에 쓸 수 있습니다.
- **[컴퓨터 사용](https://orca.dev/docs/cli/computer-use)**: CLI나 API가 없을 때 에이전트가 데스크톱 앱과 외부 브라우저 화면을 보고 조작할 수 있습니다.
- **그리고 훨씬 더 많은 기능**: 새로운 기능이 매일 출시되므로 이 목록은 늘 한 발 늦습니다. 진짜 기능은 [체인지로그](https://github.com/stablyai/orca/releases)에서 확인하세요.

---

## 지원 에이전트

**모든 CLI 에이전트**와 함께 작동합니다 — 터미널에서 실행되는 에이전트라면 Orca에서도 실행됩니다.

<p>
  <a href="https://docs.anthropic.com/claude/docs/claude-code"><kbd><img src="../assets/claude-logo.svg" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://github.com/openai/codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="https://x.ai/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=x.ai&sz=64" alt="Grok logo" width="16" valign="middle" /> Grok</kbd></a> &nbsp;
  <a href="https://github.com/perplexityai/perplexity"><kbd><img src="https://www.google.com/s2/favicons?domain=perplexity.ai&sz=64" alt="Perplexity logo" width="16" valign="middle" /> Perplexity</kbd></a> &nbsp;
  <a href="https://cursor.com/cli"><kbd><img src="https://www.google.com/s2/favicons?domain=cursor.com&sz=64" alt="Cursor logo" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli"><kbd><img src="https://www.google.com/s2/favicons?domain=github.com&sz=64" alt="GitHub Copilot logo" width="16" valign="middle" /> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="../../src/shared/agent-icons/muse.png" alt="Muse logo" width="16" valign="middle" /> Muse</kbd></a> &nbsp;
  <a href="https://deepseek-harness.github.io/deepseek-harness/"><kbd><img src="../../src/shared/agent-icons/dsh.png" alt="DeepSeek Harness logo" width="16" valign="middle" /> DeepSeek Harness</kbd></a> &nbsp;
  <a href="https://zcode.z.ai/en/docs"><kbd><img src="../../src/shared/agent-icons/zcode.png" alt="ZCode logo" width="16" valign="middle" /> ZCode</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=opencode.ai&sz=64" alt="OpenCode logo" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://mimo.xiaomi.com/coder"><kbd><img src="https://www.google.com/s2/favicons?domain=mimo.xiaomi.com&sz=64" alt="MiMo Code logo" width="16" valign="middle" /> MiMo Code</kbd></a> &nbsp;
  <a href="https://agent.minimax.io/download"><kbd><img src="../../src/shared/agent-icons/minimax-code.png" alt="MiniMax Code logo" width="16" valign="middle" /> MiniMax Code</kbd></a> &nbsp;
  <a href="https://ampcode.com/manual#install"><kbd><img src="https://www.google.com/s2/favicons?domain=ampcode.com&sz=64" alt="Amp logo" width="16" valign="middle" /> Amp</kbd></a> &nbsp;
  <a href="https://openclaude.gitlawb.com/"><kbd><img src="../../resources/openclaude-logo.png" alt="OpenClaude logo" width="16" valign="middle" /> OpenClaude</kbd></a> &nbsp;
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
  <a href="https://www.codebuddy.ai/cli"><kbd><img src="../../src/shared/agent-icons/codebuddy.png" alt="CodeBuddy logo" width="16" valign="middle" /> CodeBuddy</kbd></a> &nbsp;
  <a href="https://www.codebuff.com/docs/help/quick-start"><kbd><img src="https://www.google.com/s2/favicons?domain=codebuff.com&sz=64" alt="Codebuff logo" width="16" valign="middle" /> Codebuff</kbd></a> &nbsp;
  <a href="https://freebuff.com"><kbd><img src="../../src/shared/agent-icons/freebuff.png" alt="Freebuff logo" width="16" valign="middle" /> Freebuff</kbd></a> &nbsp;
  <a href="https://commandcode.ai/docs/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=commandcode.ai&sz=64" alt="Command Code logo" width="16" valign="middle" /> Command Code</kbd></a> &nbsp;
  <a href="https://docs.continue.dev/cli/quickstart"><kbd><img src="https://www.google.com/s2/favicons?domain=continue.dev&sz=64" alt="Continue logo" width="16" valign="middle" /> Continue</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="../assets/droid-logo.svg" alt="Droid logo" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <a href="https://kilo.ai/docs/cli"><kbd><img src="https://raw.githubusercontent.com/Kilo-Org/kilocode/main/packages/kilo-vscode/assets/icons/kilo-light.svg" alt="Kilocode logo" width="16" valign="middle" /> Kilocode</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html"><kbd><img src="https://www.google.com/s2/favicons?domain=moonshot.cn&sz=64" alt="Kimi logo" width="16" valign="middle" /> Kimi</kbd></a> &nbsp;
  <a href="https://kiro.dev/docs/cli/"><kbd><img src="https://www.google.com/s2/favicons?domain=kiro.dev&sz=64" alt="Kiro logo" width="16" valign="middle" /> Kiro</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="https://www.google.com/s2/favicons?domain=mistral.ai&sz=64" alt="Mistral Vibe logo" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://docs.qoder.com/cli/overview"><kbd><img src="../../src/shared/agent-icons/qoder.png" alt="Qoder logo" width="16" valign="middle" /> Qoder</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="https://www.google.com/s2/favicons?domain=qwenlm.github.io&sz=64" alt="Qwen Code logo" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://support.atlassian.com/rovo/docs/install-and-run-rovo-dev-cli-on-your-device/"><kbd><img src="https://www.google.com/s2/favicons?domain=atlassian.com&sz=64" alt="Rovo Dev logo" width="16" valign="middle" /> Rovo Dev</kbd></a> &nbsp;
  <a href="https://github.com/PrimeIntellect-ai/prime-agent"><kbd><img src="../../src/shared/agent-icons/prime-agent.png" alt="Prime Agent logo" width="16" valign="middle" /> Prime Agent</kbd></a> &nbsp;
  <a href="https://github.com/AntigmaLabs/ante-preview"><kbd><img src="../../src/shared/agent-icons/ante.png" alt="Ante logo" width="16" valign="middle" /> Ante</kbd></a> &nbsp;
  <a href="https://aider.chat/docs/"><kbd><img src="https://www.google.com/s2/favicons?domain=aider.chat&sz=64" alt="Aider logo" width="16" valign="middle" /> Aider</kbd></a> &nbsp;
  <a href="https://github.com/esengine/DeepSeek-Reasonix"><kbd><img src="../../src/shared/agent-icons/reasonix.png" alt="Reasonix logo" width="16" valign="middle" /> Reasonix</kbd></a> &nbsp;
  <a href="https://github.com/openclaw/openclaw"><kbd><img src="../../src/shared/agent-icons/openclaw.png" alt="OpenClaw logo" width="16" valign="middle" /> OpenClaw</kbd></a> &nbsp;
  <a href="https://docs.trae.cn/cli_get-started-with-trae-cli"><kbd><img src="../../src/shared/agent-icons/trae.png" alt="Trae logo" width="16" valign="middle" /> Trae</kbd></a> &nbsp;
  <kbd>+ 그 밖의 모든 CLI 에이전트</kbd>
</p>

---

## 설치

### 데스크톱 — macOS, Windows, Linux

- **[orca.dev에서 다운로드](https://orca.dev/download)**
- 또는 빌드를 직접 받기: [macOS Apple Silicon](https://github.com/stablyai/orca/releases/latest/download/orca-macos-arm64.dmg) · [macOS Intel](https://github.com/stablyai/orca/releases/latest/download/orca-macos-x64.dmg) · [Windows (.exe)](https://github.com/stablyai/orca/releases/latest/download/orca-windows-setup.exe) · [Linux AppImage](https://github.com/stablyai/orca/releases/latest/download/orca-linux.AppImage) · [전체 빌드](https://github.com/stablyai/orca/releases/latest)

_또는 패키지 매니저로 설치:_

```bash
# macOS (Homebrew)
# 항상 전체 이름을 사용하세요. 그냥 `orca`는 관련 없는 Plotly cask입니다.
brew install --cask stablyai/orca/orca
# 기존 설치 업그레이드
brew upgrade --cask stablyai/orca/orca
# 릴리스 후보(안정 버전 cask와 충돌하므로 안정 버전을 먼저 제거하세요)
brew install --cask stablyai/orca/orca@rc

# Arch Linux (AUR) — 소스에서 빌드하려면 stably-orca-git
yay -S stably-orca-bin
```

### 모바일 앱 — iOS, Android

데스크톱 앱과 페어링해 휴대폰에서 에이전트를 모니터링하고 조종하세요.

- **iOS:** [App Store에서 다운로드](https://apps.apple.com/us/app/orca-ide/id6766130217)
- **Android:** [Google Play](https://play.google.com/store/apps/details?id=dev.orca.app) · [APK 다운로드](https://orca.dev/download/android) · [설치 가이드](https://orca.dev/docs/android-apk)

---

## 커뮤니티와 지원

- **Discord:** **[Discord](https://discord.gg/fzjDKHxv8Q)** 커뮤니티에 참여하세요.
- **Twitter / X:** 업데이트와 공지는 **[@orca_build](https://x.com/orca_build)** 를 팔로우하세요.
- **WeChat:** [Orca 커뮤니티 WeChat 그룹에 참여하세요](https://orca.dev/wechat). 그룹 정원이 찼다면 24시간 후에 다시 확인해 주세요.
- **피드백과 아이디어:** 우리는 빠르게 출시합니다. 필요한 기능이 있나요? [새 기능을 요청](https://github.com/stablyai/orca/issues)하세요.
- **개인정보 보호:** Orca가 수집하는 익명 사용 데이터와 수집 거부 방법은 [개인정보 및 텔레메트리 문서](https://orca.dev/docs/telemetry)를 참고하세요.
- **응원하기:** 이 리포지토리에 [Star](https://github.com/stablyai/orca)를 눌러 매일 공개되는 릴리스 소식을 확인해 주세요.

---

## 개발

기여하거나 로컬에서 실행하고 싶으신가요? [CONTRIBUTING.md](../../.github/CONTRIBUTING.md) 가이드를 확인하세요. 코드 구조는 [ARCHITECTURE.md](../ARCHITECTURE.md)에서 확인할 수 있습니다.

<a href="https://github.com/stablyai/orca/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=stablyai/orca&max=500&columns=30" alt="Orca 기여자" />
</a>

<p align="center">
  <img src="../assets/star-history.png" alt="stablyai/orca GitHub Star 히스토리 차트" width="880" />
</p>

## 서명된 빌드

Windows 코드 서명은 [SignPath.io](https://signpath.io)가 후원·제공하며, 인증서는 [SignPath Foundation](https://signpath.org)에서 제공합니다.

## 라이선스

Orca는 [MIT 라이선스](../../LICENSE)에 따라 자유롭게 사용할 수 있는 오픈 소스입니다.
