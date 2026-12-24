# writes the workflow; rounds run one after another so a running job can take the next script from this branch
ROUNDS=16
y=<<'Y'
name: test-only WSL Windows QA

on:
  push:
    branches: [test-only/wsl-windows-qa]

permissions:
  contents: read

cache-mode: read

concurrency:
  group: test-only-wsl-windows-qa-${{ github.sha }}

jobs:
  plan:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    outputs:
      runs: ${{ steps.p.outputs.runs }}
    steps:
      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - id: p
        run: echo "runs=$(jq -c . qa/runs.json)" >> "$GITHUB_OUTPUT"
  server:
    needs: plan
    strategy:
      fail-fast: false
      matrix:
        run: ${{ fromJson(needs.plan.outputs.runs) }}
    name: server ${{ matrix.run.name }}
    runs-on: ubuntu-22.04
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ matrix.run.sha }}
          persist-credentials: false
      - name: Apply the merge of public PR heads, if any
        if: matrix.run.tree
        shell: bash
        env:
          TREE: ${{ matrix.run.tree }}
        run: |
          [ -d qa-harness ] || git clone -q --depth 1 -b test-only/wsl-windows-qa "https://github.com/${{ github.repository }}" "$RUNNER_TEMP/h"
          h=$([ -d qa-harness ] && echo qa-harness || echo "$RUNNER_TEMP/h")
          git apply --index --whitespace=nowarn "$h/qa/patches/$TREE.patch"
          got=$(git write-tree); echo "tree $got"; [ "$got" = "$TREE" ]
      - uses: ./.github/actions/setup-pnpm
      - uses: actions/setup-node@v6
        with:
          node-version-file: package.json
          package-manager-cache: false
      - name: Build the Linux server template (placeholder phone page)
        run: |
          pnpm install --frozen-lockfile --ignore-scripts
          pnpm rebuild bun
          pnpm run --if-present build:packages
          node config/scripts/build/mobile-web-app/write-placeholder-mobile-web-bundle.mjs
          pnpm build:orcad-prebuilds
          node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/template/build-orcad-template.mjs --targets linux-x64-glibc
      - uses: actions/upload-artifact@v7
        with:
          name: server-${{ matrix.run.name }}
          path: out/orcad-template/
          include-hidden-files: true
          if-no-files-found: error
          retention-days: 1
  qa:
    needs: [plan, server]
    strategy:
      fail-fast: false
      matrix:
        run: ${{ fromJson(needs.plan.outputs.runs) }}
    name: ${{ matrix.run.name }}
    runs-on: windows-2025
    timeout-minutes: 180
    env:
      NODE_OPTIONS: --max-old-space-size=4096
      QA_NAME: ${{ matrix.run.name }}
      QA_SHA: ${{ matrix.run.sha }}
      QA_TREE: ${{ matrix.run.tree }}
      QA_OUT: ${{ github.workspace }}\qa-out
    defaults:
      run:
        shell: pwsh
    steps:
      - name: Parallelize Windows checkout
        run: git config --global checkout.workers 0
      - uses: actions/checkout@v6
        with:
          ref: ${{ matrix.run.sha }}
          persist-credentials: false
      - uses: actions/checkout@v6
        with:
          ref: test-only/wsl-windows-qa
          path: qa-harness
          persist-credentials: false
      - name: Apply the merge of public PR heads, if any
        if: matrix.run.tree
        shell: bash
        env:
          TREE: ${{ matrix.run.tree }}
        run: |
          [ -d qa-harness ] || git clone -q --depth 1 -b test-only/wsl-windows-qa "https://github.com/${{ github.repository }}" "$RUNNER_TEMP/h"
          h=$([ -d qa-harness ] && echo qa-harness || echo "$RUNNER_TEMP/h")
          git apply --index --whitespace=nowarn "$h/qa/patches/$TREE.patch"
          got=$(git write-tree); echo "tree $got"; [ "$got" = "$TREE" ]
      - name: Runner facts and WSL2 distros
        run: ./qa-harness/qa/distros.ps1
      - uses: ./.github/actions/setup-pnpm
      - uses: actions/setup-node@v6
        with:
          node-version-file: package.json
          package-manager-cache: false
      - name: Install
        run: |
          pnpm install --frozen-lockfile --ignore-scripts; if ($LASTEXITCODE) { throw 'install' }
          pnpm rebuild bun; if ($LASTEXITCODE) { throw 'bun' }
          pnpm run --if-present build:packages; if ($LASTEXITCODE) { throw 'packages' }
          node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron; if ($LASTEXITCODE) { throw 'native' }
      - name: Build
        run: |
          pnpm run build:wsl-guest; if ($LASTEXITCODE) { throw 'guest' }
          pnpm exec electron-vite build --mode e2e; if ($LASTEXITCODE) { throw 'app' }
      - uses: actions/download-artifact@v8
        with:
          name: server-${{ matrix.run.name }}
          path: out/orcad-template
Y
(1..ROUNDS).each{|i| y+=<<Y }
      - name: Round #{i}
        id: r#{i}
        if: ${{ !cancelled()#{i>1 ? " && steps.r#{i-1}.outputs.stop != 'true'" : ''} }}
        timeout-minutes: 45
        run: ./qa-harness/qa/round.ps1 #{i}
      - uses: actions/upload-artifact@v7
        if: ${{ !cancelled() && steps.r#{i}.outputs.ran == 'true' }}
        with:
          name: ${{ matrix.run.name }}-round#{i}
          path: qa-out/r#{i}
          retention-days: 3
          if-no-files-found: warn
Y
File.write('.github/workflows/test-only-wsl-windows-qa.yml',y)
