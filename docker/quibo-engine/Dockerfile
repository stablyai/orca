# syntax=docker/dockerfile:1
# Build from the repo root: docker build -f docker/quibo-engine/Dockerfile .
FROM node:24-bookworm-slim AS manifests
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY config/pnpmfile.cjs config/pnpmfile.cjs
COPY config/patches config/patches
COPY src/packages/process-host/package.json src/packages/process-host/package.json
COPY src/packages/quibo-engine/package.json src/packages/quibo-engine/package.json

FROM manifests AS build
RUN pnpm install --frozen-lockfile --ignore-scripts --filter '@quibo/engine...'
COPY src/shared/filesystem/file-lock.ts src/shared/filesystem/file-lock.ts
COPY src/packages/process-host src/packages/process-host
COPY src/packages/quibo-engine src/packages/quibo-engine
# Run the builder directly: `pnpm run` would first install the whole workspace.
RUN cd src/packages/process-host && node_modules/.bin/tsx --conditions=orca-source scripts/build-dist.mjs
RUN cd src/packages/quibo-engine && node_modules/.bin/tsx --conditions=orca-source ../process-host/scripts/build-dist.mjs .
# No .git in the context: the build passes the commit /connect reports (Q-384).
ARG QUIBO_ENGINE_COMMIT=""
ARG QUIBO_ENGINE_COMMIT_TIME=""
RUN cd src/packages/quibo-engine && node scripts/write-build-info.mjs

FROM manifests AS dependencies
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter '@quibo/engine...'

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies /app /app
COPY --from=build /app/src/packages/process-host/dist src/packages/process-host/dist
COPY --from=build /app/src/packages/quibo-engine/dist src/packages/quibo-engine/dist
COPY src/packages/quibo-engine/hooks src/packages/quibo-engine/hooks
COPY src/packages/quibo-engine/migrations src/packages/quibo-engine/migrations
COPY --chmod=755 docker/quibo-engine/entrypoint.sh /app/entrypoint.sh
COPY docker/quibo-engine/healthcheck.cjs /app/healthcheck.cjs
# The env file holds the DSN and the issued token; it is written at run time, never at build time.
RUN install -d -o node -g node -m 700 /data
VOLUME /data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["node", "/app/healthcheck.cjs"]
ENTRYPOINT ["/app/entrypoint.sh"]
