import React, { useState } from "react";
import { Image as ExpoImage } from "expo-image";
import { Text, View, type ImageStyle } from "react-native";
import { createReactComponent } from "../../adapter";
import { ImageApi } from "@a2ui/web_core/v0_9/basic_catalog";

type Fit = "cover" | "contain" | "fill" | "none" | "scaleDown";

export const Image = createReactComponent(ImageApi, ({ props }) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = typeof props.url === "string" ? props.url : "";
  // A source change clears the failure: returning to an earlier URL retries it.
  const [trackedUrl, setTrackedUrl] = useState(url);
  if (trackedUrl !== url) {
    setTrackedUrl(url);
    setFailedUrl(null);
  }
  if (!url) return null;

  const fit = (props.fit ?? "fill") as Fit;
  const variant = props.variant;

  let styleClass = "m-a2ui-leaf rounded-xl bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted";
  let imageStyle: ImageStyle = {
    height: 200,
    width: 260,
    maxWidth: "100%",
    borderRadius: 12,
  };

  if (variant === "icon") {
    styleClass = "m-a2ui-leaf rounded-none";
    imageStyle = { height: 24, width: 24 };
  } else if (variant === "avatar") {
    styleClass = "m-a2ui-leaf rounded-full";
    imageStyle = { height: 40, width: 40, borderRadius: 20 };
  } else if (variant === "smallFeature") {
    styleClass = "m-a2ui-leaf rounded-xl bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted";
    imageStyle = { height: 100, width: 100, borderRadius: 12 };
  } else if (variant === "largeFeature") {
    styleClass = "m-a2ui-leaf rounded-2xl bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted";
    imageStyle = {
      height: 300,
      width: 320,
      maxWidth: "100%",
      borderRadius: 16,
    };
  } else if (variant === "header") {
    styleClass = "m-a2ui-leaf rounded-none bg-a2ui-surface-muted dark:bg-a2ui-dark-surface-muted";
    imageStyle = { height: 200, width: 320, maxWidth: "100%" };
  }

  const contentFit = fit === "scaleDown" ? "scale-down" : fit;
  const hasFailed = failedUrl === url;

  if (hasFailed) {
    return (
      <View
        className={`${styleClass} items-center justify-center border border-dashed border-a2ui-border dark:border-a2ui-dark-border`}
        style={imageStyle}
      >
        <Text className="text-center text-xs font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted">
          Image failed
        </Text>
      </View>
    );
  }

  return (
    <ExpoImage
      accessibilityLabel={props.description || "Image"}
      source={{ uri: url }}
      recyclingKey={url}
      className={styleClass}
      style={imageStyle}
      contentFit={contentFit}
      transition={150}
      onError={(event) => {
        console.warn("[a2ui:image] failed to load", url, event.error);
        setFailedUrl(url);
      }}
      onLoad={() => {
        if (failedUrl === url) setFailedUrl(null);
      }}
    />
  );
});
