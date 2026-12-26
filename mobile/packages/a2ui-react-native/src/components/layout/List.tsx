import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { createReactComponent } from "../../adapter";
import { ListApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { ChildList } from "./ChildList";
import { mapAlign } from "./utils";

export const List = createReactComponent(
  ListApi,
  ({ props, buildChild }) => {
    const [viewportWidth, setViewportWidth] = useState(0);
    const isHorizontal = props.direction === "horizontal";

    if (isHorizontal) {
      const childMaxWidth = viewportWidth > 0 ? viewportWidth : undefined;

      return (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          onLayout={(event) => {
            setViewportWidth(event.nativeEvent.layout.width);
          }}
          style={{ flexGrow: 0, width: "100%" }}
          contentContainerStyle={{
            flexDirection: "row",
            alignItems: mapAlign(props.align),
            gap: 12,
            paddingRight: 12,
          }}
        >
          <ChildList
            childList={props.children}
            buildChild={buildChild}
            wrapChild={(child, key) => (
              <View
                key={key}
                style={{
                  flexShrink: 0,
                  maxWidth: childMaxWidth,
                }}
              >
                {child}
              </View>
            )}
          />
        </ScrollView>
      );
    }

    return (
      <View
        style={{
          flexDirection: "column",
          alignItems: mapAlign(props.align),
        }}
      >
        <ChildList childList={props.children} buildChild={buildChild} />
      </View>
    );
  },
);
